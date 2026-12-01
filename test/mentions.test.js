/**
 * Tests for outbound @-mentions (sendText).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseMentions, buildTextContent } from '../src/lib/mentions.js';

describe('parseMentions', () => {
  it('turns a LID token into @<id> and collects the JID', () => {
    assert.deepEqual(parseMentions('hi @123456789012345@lid please check'), {
      text: 'hi @123456789012345 please check',
      mentions: ['123456789012345@lid']
    });
  });

  it('turns a phone-number token into @<number> and collects the JID', () => {
    assert.deepEqual(parseMentions('@8613800138000@s.whatsapp.net done'), {
      text: '@8613800138000 done',
      mentions: ['8613800138000@s.whatsapp.net']
    });
  });

  it('handles several mentions, keeps order and removes duplicates', () => {
    const r = parseMentions('@111112222233333@lid and @8613800138000@s.whatsapp.net, again @111112222233333@lid.');
    assert.equal(r.text, '@111112222233333 and @8613800138000, again @111112222233333.');
    assert.deepEqual(r.mentions, ['111112222233333@lid', '8613800138000@s.whatsapp.net']);
  });

  it('works next to CJK text and punctuation', () => {
    const r = parseMentions('请@123456789012345@lid看一下（@8613800138000@s.whatsapp.net）');
    assert.equal(r.text, '请@123456789012345看一下（@8613800138000）');
    assert.equal(r.mentions.length, 2);
  });

  it('leaves text without a mention token unchanged', () => {
    for (const t of ['hello', '', '@someone hi', 'mail a@b.com', '@123', 'see 8613800138000@s.whatsapp.net']) {
      assert.deepEqual(parseMentions(t), { text: t, mentions: [] });
    }
  });

  it('does not match inside e-mail-like or longer strings', () => {
    for (const t of ['x@123456789012345@lid', 'a.@123456789012345@lid', '@123456789012345@lidx', '@123456789012345@s.whatsapp.netx', '@123456789012345@s.whatsapp.net.com', '@123456789012345@g.us']) {
      assert.deepEqual(parseMentions(t).mentions, [], t);
    }
  });

  it('never throws on non-string input', () => {
    assert.deepEqual(parseMentions(undefined), { text: undefined, mentions: [] });
    assert.deepEqual(parseMentions(null), { text: null, mentions: [] });
  });
});

describe('buildTextContent', () => {
  it('returns exactly { text } when there is no mention', () => {
    assert.deepEqual(buildTextContent('plain message'), { text: 'plain message' });
    assert.equal('mentions' in buildTextContent('plain'), false);
  });

  it('adds mentions when the text has a token', () => {
    assert.deepEqual(buildTextContent('ping @123456789012345@lid'), {
      text: 'ping @123456789012345',
      mentions: ['123456789012345@lid']
    });
  });
});
