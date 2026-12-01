/**
 * Tests for outbound @-mentions (sendText).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { parseMentions, buildTextContent, avoidSplittingMention, bareJid, inboundMentionedJids } from '../src/lib/mentions.js';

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

describe('avoidSplittingMention', () => {
  const text = 'x'.repeat(10) + ' @123456789012345@lid end';
  const start = 11;
  const end = start + '@123456789012345@lid'.length;

  it('moves a split inside a token back to the token start', () => {
    for (let at = start + 1; at < end; at++) assert.equal(avoidSplittingMention(text, at), start, String(at));
  });

  it('keeps a split outside any token', () => {
    assert.equal(avoidSplittingMention(text, 5), 5);
    assert.equal(avoidSplittingMention(text, start), start);
    assert.equal(avoidSplittingMention(text, end), end);
    assert.equal(avoidSplittingMention('no mentions here', 4), 4);
  });

  it('keeps the split when the token starts the text (cannot move to 0)', () => {
    assert.equal(avoidSplittingMention('@123456789012345@lid', 5), 5);
  });
});

describe('bareJid', () => {
  it('drops a device suffix', () => {
    assert.equal(bareJid('123456789012345:12@lid'), '123456789012345@lid');
    assert.equal(bareJid('8613800138000:3@s.whatsapp.net'), '8613800138000@s.whatsapp.net');
  });
  it('leaves a bare JID unchanged', () => {
    assert.equal(bareJid('123456789012345@lid'), '123456789012345@lid');
  });
});

describe('inboundMentionedJids', () => {
  it('collects mentionedJid from any message type, unique and bare', () => {
    const message = {
      extendedTextMessage: { text: '@1 @2', contextInfo: { mentionedJid: ['111112222233333@lid', '8613800138000:2@s.whatsapp.net', '111112222233333@lid'] } }
    };
    assert.deepEqual(inboundMentionedJids(message), ['111112222233333@lid', '8613800138000@s.whatsapp.net']);
    assert.deepEqual(inboundMentionedJids({ imageMessage: { contextInfo: { mentionedJid: ['123456789012345@lid'] } } }), ['123456789012345@lid']);
  });
  it('returns [] when nothing is mentioned', () => {
    assert.deepEqual(inboundMentionedJids({ conversation: 'hi' }), []);
    assert.deepEqual(inboundMentionedJids(undefined), []);
  });
});
