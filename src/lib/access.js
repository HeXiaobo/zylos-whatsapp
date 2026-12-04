/**
 * Access control for inbound messages (pure, no Baileys / fs side effects).
 *
 * WhatsApp increasingly addresses people by a privacy ID (LID, `<digits>@lid`)
 * instead of their phone number. An allowlist holds phone numbers, so a LID
 * sender must be resolved to its phone number before it is compared;
 * comparing the LID digits as if they were a phone number never matches.
 */

/** User part of a JID: digits before the device suffix and the domain. */
export function jidUser(jid) {
  if (!jid) return '';
  return String(jid).split('@')[0].split(':')[0];
}

export function isLidJid(jid) {
  return typeof jid === 'string' && /@(hosted\.)?lid$/.test(jid);
}

export function isPhoneJid(jid) {
  return typeof jid === 'string' && /@(s\.whatsapp\.net|hosted)$/.test(jid);
}

/**
 * Normalize an allowlist entry to bare digits. Accepts "+8613800138000",
 * "8613800138000", "8613800138000@s.whatsapp.net" and "123456789012345@lid".
 */
export function normalizeEntry(entry) {
  if (entry === null || entry === undefined) return '';
  return jidUser(String(entry).trim()).replace(/[^\d]/g, '');
}

/**
 * Work out who sent a message.
 *
 * The phone number is taken, in order, from the sender JID itself (when it is
 * already a phone-number JID), the alternate JID WhatsApp attaches to the
 * message key (`remoteJidAlt` in DMs, `participantAlt` in groups), and the
 * locally stored LID→phone mapping (`lookupPnForLid`). A lookup failure is
 * treated as "unknown", never as an error.
 *
 * @param {object} p
 * @param {string} p.senderJid - sender as addressed (phone JID or LID)
 * @param {string} [p.altJid] - key.remoteJidAlt / key.participantAlt
 * @param {(lid: string) => Promise<string|null>} [p.lookupPnForLid]
 * @returns {Promise<{ phone: string, lid: string, source: string }>}
 *   `phone` / `lid` are bare digits or ''. `source` says where the phone came
 *   from: 'jid' | 'alt' | 'mapping' | 'none'.
 */
export async function resolveSender({ senderJid, altJid, lookupPnForLid }) {
  let phone = '';
  let lid = '';
  let source = 'none';

  if (isPhoneJid(senderJid)) {
    phone = jidUser(senderJid);
    source = 'jid';
    if (isLidJid(altJid)) lid = jidUser(altJid);
  } else if (isLidJid(senderJid)) {
    lid = jidUser(senderJid);
    if (isPhoneJid(altJid)) {
      phone = jidUser(altJid);
      source = 'alt';
    } else if (lookupPnForLid) {
      try {
        const pn = await lookupPnForLid(senderJid);
        if (isPhoneJid(pn)) {
          phone = jidUser(pn);
          source = 'mapping';
        }
      } catch { /* unknown */ }
    }
  }
  return { phone, lid, source };
}

/** True when an allowlist contains the sender's phone number or LID. */
export function allowlistIncludes(list, sender) {
  if (!Array.isArray(list) || list.length === 0) return false;
  const ids = [sender?.phone, sender?.lid].filter(Boolean);
  if (ids.length === 0) return false;
  return list.some((entry) => {
    const n = normalizeEntry(entry);
    return n !== '' && ids.includes(n);
  });
}

/**
 * Decide whether a message may reach the agent.
 *
 * @param {object} config - component config
 * @param {object} p
 * @param {{ phone: string, lid: string }} p.sender - from resolveSender()
 * @param {string} p.senderJid
 * @param {string} p.chatJid
 * @param {boolean} p.isGroupMsg
 * @param {string|null} [p.selfLid]
 * @returns {boolean}
 */
export function checkAccess(config, { sender, senderJid, chatJid, isGroupMsg, selfLid }) {
  // Self-chat ("Message Yourself") is always allowed: it is the account owner by definition.
  const selfLidNum = selfLid ? jidUser(selfLid) : null;
  const senderNum = jidUser(senderJid);
  const chatNum = jidUser(chatJid);
  if (selfLidNum && (selfLidNum === senderNum || selfLidNum === chatNum)) {
    return true;
  }

  // Owner always allowed (owner.jid may be a phone JID or a LID).
  const ownerNum = jidUser(config.owner?.jid);
  if (ownerNum && (ownerNum === senderNum || ownerNum === sender?.phone || ownerNum === sender?.lid)) {
    return true;
  }

  if (isGroupMsg) {
    switch (config.groupPolicy) {
      case 'disabled': return false;
      case 'open': return true;
      case 'allowlist': {
        const group = config.groups?.[chatJid];
        if (!group) return false;
        if (group.allowFrom?.length > 0) return allowlistIncludes(group.allowFrom, sender);
        return true;
      }
      default: return false;
    }
  }
  switch (config.dmPolicy) {
    case 'open': return true;
    case 'allowlist': return allowlistIncludes(config.dmAllowFrom, sender);
    case 'owner': return false;
    default: return false;
  }
}

/** Human-readable sender for logs and alerts: "+<phone> (LID <lid>)". */
export function describeSender(sender, senderJid) {
  const parts = [];
  if (sender?.phone) parts.push(`+${sender.phone}`);
  if (sender?.lid) parts.push(sender.phone ? `(LID ${sender.lid})` : `LID ${sender.lid} (phone unknown)`);
  return parts.length > 0 ? parts.join(' ') : String(senderJid || 'unknown');
}
