/**
 * Tell the owner when the access policy blocks a message.
 *
 * A blocked message never reaches the agent, so without an alert nobody
 * notices that a customer is being ignored. The alert goes to Zylos's
 * `alert_target` (the owner's channel, e.g. "lark:<chat>|type:p2p") through
 * comm-bridge's c4-send, and is sent at most once per sender per cooldown.
 * Without an alert_target (older Core, or not configured) only the log line
 * remains.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';

export const DENY_ALERT_COOLDOWN_MS = 60 * 60 * 1000;
/** At most this many alerts in total per cooldown window, across all senders. */
export const DENY_ALERT_MAX_PER_WINDOW = 10;

export function zylosConfigPath(zylosDir = process.env.ZYLOS_DIR || path.join(os.homedir(), 'zylos')) {
  return path.join(zylosDir, '.zylos/config.json');
}

/**
 * Parse an alert_target value "<channel>:<endpoint>". Returns null for a
 * missing, malformed or "default" value, and for the whatsapp channel itself
 * (alerting into WhatsApp could reach the blocked person's chat).
 */
export function parseAlertTarget(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (!v || v === 'default' || /[\0\r\n]/.test(v)) return null;
  const colon = v.indexOf(':');
  if (colon <= 0 || colon === v.length - 1) return null;
  const channel = v.slice(0, colon).trim();
  const endpoint = v.slice(colon + 1).trim();
  if (!channel || !endpoint || channel === 'whatsapp') return null;
  return { channel, endpoint };
}

/** Read alert_target from Zylos's config.json; null when unavailable. */
export function readAlertTarget(configPath = zylosConfigPath()) {
  try {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return parseAlertTarget(config?.alert_target);
  } catch {
    return null;
  }
}

/** Send one message through comm-bridge's c4-send (body on stdin). */
export function sendViaC4({ c4Send, channel, endpoint, text, execFileImpl = execFile }) {
  return new Promise((resolve, reject) => {
    // Same environment Core uses for system notices: no session identity,
    // recorded as a system notice rather than an agent reply.
    const env = { ...process.env };
    delete env.ZYLOS_RUN_ID;
    delete env.ZYLOS_SESSION_GROUP;
    env.ZYLOS_SYSTEM_SEND = '1';
    const child = execFileImpl(process.execPath, [c4Send, channel, endpoint],
      { env, timeout: 30000, encoding: 'utf8' },
      (err) => (err ? reject(err) : resolve(true)));
    child.stdin?.on('error', reject);
    child.stdin?.end(text + '\n');
  });
}

/**
 * Whether a blocked message is worth an owner alert. Only blocks that may be
 * a misconfiguration are reported: a private message under dmPolicy=allowlist,
 * or a group message in a configured group whose allowFrom list rejected the
 * sender. Blocks that are the policy's plain intent (dmPolicy=owner,
 * groupPolicy=disabled, groups that are not configured) are never reported,
 * and neither are messages without content (reactions, edits, protocol).
 */
export function shouldAlertDenied(config, { isGroupMsg, chatJid, hasContent }) {
  if (!hasContent) return false;
  if (config?.denyAlert === false) return false;
  if (!isGroupMsg) return config?.dmPolicy === 'allowlist';
  if (config?.groupPolicy !== 'allowlist') return false;
  const group = config.groups?.[chatJid];
  return Boolean(group && Array.isArray(group.allowFrom) && group.allowFrom.length > 0);
}

/** Strip control characters / line breaks and cap the length of a display name. */
export function sanitizeName(name, max = 64) {
  if (typeof name !== 'string') return '';
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max) + '…' : clean;
}

export function formatDenyAlert({ who, name, chatJid, isGroupMsg, policy, groupName }) {
  const safeName = sanitizeName(name);
  const safeGroup = sanitizeName(groupName);
  groupName = safeGroup;
  const label = safeName ? `${safeName} ${who}` : who;
  if (isGroupMsg) {
    return `[WhatsApp] A message from ${label} in group ${groupName || chatJid} was blocked ` +
      `(groupPolicy=${policy}); the agent did not receive it. ` +
      'Further blocked messages from this sender are not reported for the next hour.\n' +
      `[WhatsApp] 群「${groupName || chatJid}」里 ${label} 的消息被访问策略拦截（groupPolicy=${policy}），Agent 没有收到。` +
      '一小时内同一发送方不再重复提醒。';
  }
  return `[WhatsApp] A private message from ${label} was blocked (dmPolicy=${policy}); ` +
    'the agent did not receive it. To allow this sender, add the number with ' +
    '`node ~/zylos/.claude/skills/whatsapp/src/admin.js add-dm-allow <phone>`. ' +
    'Further blocked messages from this sender are not reported for the next hour.\n' +
    `[WhatsApp] ${label} 发来的私聊被访问策略拦截（dmPolicy=${policy}），Agent 没有收到。` +
    '如需放行，用 admin.js add-dm-allow 把号码加进白名单。一小时内同一发送方不再重复提醒。';
}

/**
 * @param {object} deps
 * @param {() => ({channel: string, endpoint: string}|null)} deps.readTarget
 * @param {(target: object, text: string) => Promise<unknown>} deps.send
 * @returns {(info: object) => Promise<boolean>} resolves true when an alert was sent
 */
export function createDenyAlerter({
  readTarget,
  send,
  cooldownMs = DENY_ALERT_COOLDOWN_MS,
  maxPerWindow = DENY_ALERT_MAX_PER_WINDOW,
  now = Date.now,
  logger = console
}) {
  const sentAt = new Map();
  return async function alertDenied(info) {
    const key = `${info.chatJid}|${info.senderKey}`;
    const at = now();
    if (at - (sentAt.get(key) ?? -Infinity) < cooldownMs) return false;
    for (const [k, t] of sentAt) if (at - t >= cooldownMs) sentAt.delete(k);
    if (sentAt.size >= maxPerWindow) {
      logger.log('[whatsapp] Deny alert limit reached for this hour; not reporting this blocked message');
      return false;
    }

    const target = readTarget();
    if (!target) {
      logger.log('[whatsapp] No alert_target configured; blocked message not reported to the owner');
      return false;
    }
    sentAt.set(key, at);
    try {
      await send(target, formatDenyAlert(info));
      return true;
    } catch (err) {
      logger.error(`[whatsapp] Failed to alert owner about a blocked message: ${err.message}`);
      return false;
    }
  };
}
