/**
 * Tests for access control: LID senders are resolved to phone numbers before
 * the allowlist check (the 12-04 missed-customer incident).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  jidUser, normalizeEntry, resolveSender, allowlistIncludes, checkAccess, describeSender
} from '../src/lib/access.js';

const CUSTOMER_LID = '49912687366308@lid';
const CUSTOMER_PN = '8613527282452';
const SELF_LID = '268809889911008:9@lid';

const mapping = { [CUSTOMER_LID]: `${CUSTOMER_PN}:0@s.whatsapp.net` };
const lookup = async (lid) => mapping[lid] ?? null;

function dmConfig(overrides = {}) {
  return {
    owner: { bound: true, jid: '268809889911008@lid' },
    dmPolicy: 'allowlist',
    dmAllowFrom: [`+${CUSTOMER_PN}`],
    groupPolicy: 'disabled',
    groups: {},
    ...overrides
  };
}

describe('jidUser / normalizeEntry', () => {
  it('strips device suffix, domain and plus sign', () => {
    assert.equal(jidUser('8613527282452:12@s.whatsapp.net'), '8613527282452');
    assert.equal(jidUser('49912687366308@lid'), '49912687366308');
    assert.equal(normalizeEntry('+86 135-2728-2452'), '8613527282452');
    assert.equal(normalizeEntry('49912687366308@lid'), '49912687366308');
    assert.equal(normalizeEntry(null), '');
  });
});

describe('resolveSender', () => {
  it('uses a phone-number sender JID as is', async () => {
    const s = await resolveSender({ senderJid: `${CUSTOMER_PN}@s.whatsapp.net`, lookupPnForLid: lookup });
    assert.deepEqual(s, { phone: CUSTOMER_PN, lid: '', source: 'jid' });
  });

  it('prefers the alternate JID WhatsApp attaches to the key', async () => {
    const s = await resolveSender({
      senderJid: CUSTOMER_LID,
      altJid: `${CUSTOMER_PN}@s.whatsapp.net`,
      lookupPnForLid: async () => { throw new Error('must not be called'); }
    });
    assert.deepEqual(s, { phone: CUSTOMER_PN, lid: '49912687366308', source: 'alt' });
  });

  it('falls back to the stored LID mapping', async () => {
    const s = await resolveSender({ senderJid: CUSTOMER_LID, lookupPnForLid: lookup });
    assert.deepEqual(s, { phone: CUSTOMER_PN, lid: '49912687366308', source: 'mapping' });
  });

  it('leaves the phone unknown when there is no mapping or the lookup fails', async () => {
    const none = await resolveSender({ senderJid: '111@lid', lookupPnForLid: lookup });
    assert.deepEqual(none, { phone: '', lid: '111', source: 'none' });
    const failed = await resolveSender({
      senderJid: '111@lid', lookupPnForLid: async () => { throw new Error('boom'); }
    });
    assert.equal(failed.phone, '');
  });

  it('never takes LID digits for a phone number', async () => {
    const s = await resolveSender({ senderJid: CUSTOMER_LID });
    assert.equal(s.phone, '');
  });
});

describe('allowlistIncludes', () => {
  it('matches a phone entry or a LID entry, in any accepted format', () => {
    const sender = { phone: CUSTOMER_PN, lid: '49912687366308' };
    assert.equal(allowlistIncludes([`+${CUSTOMER_PN}`], sender), true);
    assert.equal(allowlistIncludes([CUSTOMER_PN], sender), true);
    assert.equal(allowlistIncludes(['49912687366308@lid'], sender), true);
    assert.equal(allowlistIncludes(['+8613800138000'], sender), false);
    assert.equal(allowlistIncludes([], sender), false);
    assert.equal(allowlistIncludes(['', null], { phone: '', lid: '' }), false);
  });
});

describe('checkAccess', () => {
  it('lets an allowlisted customer through when they write from a LID (the incident)', async () => {
    const sender = await resolveSender({ senderJid: CUSTOMER_LID, lookupPnForLid: lookup });
    assert.equal(checkAccess(dmConfig(), {
      sender, senderJid: CUSTOMER_LID, chatJid: CUSTOMER_LID, isGroupMsg: false, selfLid: SELF_LID
    }), true);
  });

  it('still blocks a LID sender who is not on the allowlist', async () => {
    const sender = await resolveSender({ senderJid: '777@lid', lookupPnForLid: lookup });
    assert.equal(checkAccess(dmConfig(), {
      sender, senderJid: '777@lid', chatJid: '777@lid', isGroupMsg: false, selfLid: SELF_LID
    }), false);
  });

  it('allows self-chat and the bound owner', () => {
    const cfg = dmConfig({ dmPolicy: 'owner', owner: { bound: true, jid: `${CUSTOMER_PN}@s.whatsapp.net` } });
    assert.equal(checkAccess(cfg, {
      sender: { phone: '', lid: '268809889911008' }, senderJid: '268809889911008@lid',
      chatJid: '268809889911008@lid', isGroupMsg: false, selfLid: SELF_LID
    }), true);
    // Owner bound by phone, now writing from a LID that maps to that phone.
    assert.equal(checkAccess(cfg, {
      sender: { phone: CUSTOMER_PN, lid: '49912687366308' }, senderJid: CUSTOMER_LID,
      chatJid: CUSTOMER_LID, isGroupMsg: false, selfLid: SELF_LID
    }), true);
  });

  it('resolves group allowFrom the same way', () => {
    const group = '120363000000000000@g.us';
    const cfg = dmConfig({ groupPolicy: 'allowlist', groups: { [group]: { allowFrom: [`+${CUSTOMER_PN}`] } } });
    const args = { senderJid: CUSTOMER_LID, chatJid: group, isGroupMsg: true, selfLid: SELF_LID };
    assert.equal(checkAccess(cfg, { ...args, sender: { phone: CUSTOMER_PN, lid: '49912687366308' } }), true);
    assert.equal(checkAccess(cfg, { ...args, sender: { phone: '', lid: '49912687366308' } }), false);
  });

  it('keeps open / disabled / owner policies unchanged', () => {
    const sender = { phone: '1', lid: '' };
    const base = { sender, senderJid: '1@s.whatsapp.net', chatJid: '1@s.whatsapp.net', isGroupMsg: false };
    assert.equal(checkAccess(dmConfig({ dmPolicy: 'open' }), base), true);
    assert.equal(checkAccess(dmConfig({ dmPolicy: 'owner' }), base), false);
    assert.equal(checkAccess(dmConfig(), { ...base, chatJid: 'x@g.us', isGroupMsg: true }), false);
  });
});

describe('describeSender', () => {
  it('shows phone and LID, or says the phone is unknown', () => {
    assert.equal(describeSender({ phone: CUSTOMER_PN, lid: '499' }), `+${CUSTOMER_PN} (LID 499)`);
    assert.equal(describeSender({ phone: '', lid: '499' }), 'LID 499 (phone unknown)');
    assert.equal(describeSender({ phone: '', lid: '' }, 'x@y'), 'x@y');
  });
});

describe('checkAccess rejections (table)', () => {
  const group = '120363000000000000@g.us';
  const lidOnly = { phone: '', lid: '49912687366308' };
  const stranger = { phone: '8613800000000', lid: '555' };
  const cases = [
    ['unresolved LID vs phone allowlist', dmConfig(), lidOnly, false],
    ['stranger vs allowlist', dmConfig(), stranger, false],
    ['empty allowlist', dmConfig({ dmAllowFrom: [] }), stranger, false],
    ['missing allowlist', dmConfig({ dmAllowFrom: undefined }), stranger, false],
    ['owner policy, not owner', dmConfig({ dmPolicy: 'owner' }), stranger, false],
    ['unknown policy', dmConfig({ dmPolicy: 'weird' }), stranger, false],
    ['group disabled', dmConfig({ groupPolicy: 'disabled' }), stranger, false, true],
    ['group not configured', dmConfig({ groupPolicy: 'allowlist' }), stranger, false, true],
    ['group allowFrom miss', dmConfig({ groupPolicy: 'allowlist', groups: { [group]: { allowFrom: ['+1'] } } }), stranger, false, true],
    ['unknown group policy', dmConfig({ groupPolicy: 'weird' }), stranger, false, true]
  ];
  for (const [name, cfg, sender, expected, isGroupMsg = false] of cases) {
    it(name, () => {
      const chatJid = isGroupMsg ? group : '555@lid';
      assert.equal(checkAccess({ ...cfg, owner: { jid: '' } }, {
        sender, senderJid: '555@lid', chatJid, isGroupMsg, selfLid: SELF_LID
      }), expected);
    });
  }
});
