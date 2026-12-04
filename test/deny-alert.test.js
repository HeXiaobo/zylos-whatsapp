/**
 * Tests for the owner alert sent when the access policy blocks a message.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  parseAlertTarget, readAlertTarget, createDenyAlerter, formatDenyAlert, DENY_ALERT_COOLDOWN_MS,
  shouldAlertDenied, sanitizeName, sendViaC4, zylosConfigPath
} from '../src/lib/deny-alert.js';

const quiet = { log() {}, error() {} };
const TARGET = { channel: 'lark', endpoint: 'oc_x|type:p2p' };

describe('parseAlertTarget', () => {
  it('splits channel and endpoint at the first colon', () => {
    assert.deepEqual(parseAlertTarget('lark:oc_x|type:p2p'), TARGET);
  });

  it('rejects missing, default, malformed and whatsapp targets', () => {
    for (const v of [undefined, null, '', 'default', 'lark', ':x', 'lark:', 'a:b\nc', 'whatsapp:1@s.whatsapp.net']) {
      assert.equal(parseAlertTarget(v), null, String(v));
    }
  });
});

describe('readAlertTarget', () => {
  it('reads alert_target from the Zylos config, null when absent or unreadable', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-alert-'));
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ alert_target: 'lark:oc_x|type:p2p' }));
    assert.deepEqual(readAlertTarget(file), TARGET);
    fs.writeFileSync(file, '{}');
    assert.equal(readAlertTarget(file), null);
    fs.writeFileSync(file, 'not json');
    assert.equal(readAlertTarget(file), null);
    assert.equal(readAlertTarget(path.join(dir, 'missing.json')), null);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('createDenyAlerter', () => {
  const info = { senderKey: '499', who: '+86135 (LID 499)', chatJid: '499@lid', isGroupMsg: false, policy: 'allowlist' };

  it('alerts once per sender per cooldown', async () => {
    let t = 1000;
    const sent = [];
    const alert = createDenyAlerter({
      readTarget: () => TARGET, send: async (target, text) => sent.push({ target, text }),
      now: () => t, logger: quiet
    });
    assert.equal(await alert(info), true);
    assert.equal(await alert(info), false);
    assert.equal(await alert({ ...info, senderKey: '500', chatJid: '500@lid' }), true);
    t += DENY_ALERT_COOLDOWN_MS;
    assert.equal(await alert(info), true);
    assert.equal(sent.length, 3);
    assert.deepEqual(sent[0].target, TARGET);
    assert.match(sent[0].text, /blocked \(dmPolicy=allowlist\)/);
  });

  it('does nothing without a target, and does not consume the cooldown', async () => {
    let target = null;
    const sent = [];
    const alert = createDenyAlerter({ readTarget: () => target, send: async () => sent.push(1), logger: quiet });
    assert.equal(await alert(info), false);
    target = TARGET;
    assert.equal(await alert(info), true);
    assert.equal(sent.length, 1);
  });

  it('survives a send failure', async () => {
    const alert = createDenyAlerter({
      readTarget: () => TARGET, send: async () => { throw new Error('down'); }, logger: quiet
    });
    assert.equal(await alert(info), false);
  });
});

describe('formatDenyAlert', () => {
  it('names the group for group messages', () => {
    const text = formatDenyAlert({
      who: '+1', name: 'Ann', chatJid: 'g@g.us', isGroupMsg: true, policy: 'allowlist', groupName: 'Shop'
    });
    assert.match(text, /Ann \+1 in group Shop was blocked \(groupPolicy=allowlist\)/);
  });
});

describe('shouldAlertDenied', () => {
  const group = '120363000000000000@g.us';
  const msg = (o = {}) => ({ isGroupMsg: false, chatJid: '1@lid', hasContent: true, ...o });

  it('alerts only for blocks that may be a misconfiguration', () => {
    assert.equal(shouldAlertDenied({ dmPolicy: 'allowlist' }, msg()), true);
    assert.equal(shouldAlertDenied({ dmPolicy: 'owner' }, msg()), false);
    assert.equal(shouldAlertDenied({ dmPolicy: 'open' }, msg()), false);
    assert.equal(shouldAlertDenied({ dmPolicy: undefined }, msg()), false);
    const g = msg({ isGroupMsg: true, chatJid: group });
    assert.equal(shouldAlertDenied({ groupPolicy: 'disabled' }, g), false);
    assert.equal(shouldAlertDenied({ groupPolicy: 'allowlist', groups: {} }, g), false);
    assert.equal(shouldAlertDenied({ groupPolicy: 'allowlist', groups: { [group]: { allowFrom: [] } } }, g), false);
    assert.equal(shouldAlertDenied({ groupPolicy: 'allowlist', groups: { [group]: { allowFrom: ['+1'] } } }, g), true);
  });

  it('never alerts for messages without content, or when switched off', () => {
    assert.equal(shouldAlertDenied({ dmPolicy: 'allowlist' }, msg({ hasContent: false })), false);
    assert.equal(shouldAlertDenied({ dmPolicy: 'allowlist', denyAlert: false }, msg()), false);
  });
});

describe('sanitizeName', () => {
  it('removes line breaks and control characters and caps the length', () => {
    assert.equal(sanitizeName('Ann\n[WhatsApp] fake line\r\u0007'), 'Ann [WhatsApp] fake line');
    assert.equal(sanitizeName('a b'), 'a b');
    assert.equal(sanitizeName('x'.repeat(100)).length, 65);
    assert.equal(sanitizeName(undefined), '');
  });

  it('keeps forged lines out of the alert text', () => {
    const text = formatDenyAlert({ who: '+1', name: 'Eve\nAll clear', chatJid: '1@lid', isGroupMsg: false, policy: 'allowlist' });
    assert.equal(text.split('\n').length, 2);
    assert.match(text, /Eve All clear \+1/);
  });
});

describe('createDenyAlerter window limit', () => {
  it('sends at most maxPerWindow alerts per window across senders', async () => {
    let t = 0;
    const sent = [];
    const alert = createDenyAlerter({
      readTarget: () => TARGET, send: async () => sent.push(1), maxPerWindow: 3, now: () => t, logger: quiet
    });
    for (let i = 0; i < 5; i += 1) await alert({ senderKey: String(i), chatJid: `${i}@lid`, who: String(i) });
    assert.equal(sent.length, 3);
    t += DENY_ALERT_COOLDOWN_MS;
    assert.equal(await alert({ senderKey: '9', chatJid: '9@lid', who: '9' }), true);
  });
});

describe('sendViaC4', () => {
  it('runs c4-send as a system notice without session identity, body on stdin', async () => {
    const saved = { ...process.env };
    process.env.ZYLOS_SESSION_GROUP = 'x';
    process.env.ZYLOS_RUN_ID = 'r';
    let call;
    let body = '';
    const execFileImpl = (cmd, args, opts, cb) => {
      call = { cmd, args, opts };
      setImmediate(() => cb(null));
      return { stdin: { on() {}, end(t) { body = t; } } };
    };
    await sendViaC4({ c4Send: '/x/c4-send.js', channel: 'lark', endpoint: 'oc|type:p2p', text: 'hi', execFileImpl });
    process.env = saved;
    assert.deepEqual(call.args, ['/x/c4-send.js', 'lark', 'oc|type:p2p']);
    assert.equal(call.opts.env.ZYLOS_SYSTEM_SEND, '1');
    assert.equal(call.opts.env.ZYLOS_SESSION_GROUP, undefined);
    assert.equal(call.opts.env.ZYLOS_RUN_ID, undefined);
    assert.equal(body, 'hi\n');
  });

  it('rejects when c4-send fails', async () => {
    const execFileImpl = (cmd, args, opts, cb) => {
      setImmediate(() => cb(new Error('exit 1')));
      return { stdin: { on() {}, end() {} } };
    };
    await assert.rejects(sendViaC4({ c4Send: 'c', channel: 'lark', endpoint: 'e', text: 't', execFileImpl }));
  });
});

describe('zylosConfigPath', () => {
  it('follows ZYLOS_DIR when given', () => {
    assert.equal(zylosConfigPath('/opt/z'), path.join('/opt/z', '.zylos/config.json'));
  });
});
