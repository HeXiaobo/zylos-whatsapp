/**
 * Tests for the owner alert sent when the access policy blocks a message.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  parseAlertTarget, readAlertTarget, createDenyAlerter, formatDenyAlert, DENY_ALERT_COOLDOWN_MS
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
