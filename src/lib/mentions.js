/**
 * Outbound @-mentions for sendText.
 *
 * The agent writes a mention as the full JID right after `@`:
 *   "@123456789012345@lid"           (LID)
 *   "@8613800138000@s.whatsapp.net"  (phone number)
 * WhatsApp shows a mention as "@<id>" in the text and needs the full JID in
 * `mentions` to notify the person. So each token is shortened to "@<id>" and
 * its JID is added to `mentions`. Text without such a token is returned as is.
 */

// The token must not follow a word character, `.`, `+`, `-` or `@` (so e-mail
// addresses and other longer strings are left alone) and must not be followed
// by a letter, digit, `_`, `-` or `.<word char>` (no partial domain match; a
// sentence-ending `.` is fine).
const MENTION_RE = /(?<![\w.+@-])@(\d{5,20})@(lid|s\.whatsapp\.net)(?![\w-]|\.\w)/g;

/**
 * @param {string} text - outgoing text
 * @returns {{ text: string, mentions: string[] }} display text and unique JIDs
 *   in order of first appearance (empty when the text has no mention token)
 */
export function parseMentions(text) {
  if (typeof text !== 'string' || !text.includes('@')) {
    return { text, mentions: [] };
  }
  const mentions = [];
  const out = text.replace(MENTION_RE, (_m, id, domain) => {
    const jid = `${id}@${domain}`;
    if (!mentions.includes(jid)) mentions.push(jid);
    return `@${id}`;
  });
  return { text: out, mentions };
}

/**
 * Build the Baileys message content for a text message.
 * @param {string} text
 * @returns {{ text: string, mentions?: string[] }}
 */
export function buildTextContent(text) {
  const parsed = parseMentions(text);
  if (parsed.mentions.length === 0) return { text };
  return { text: parsed.text, mentions: parsed.mentions };
}

/**
 * Move a split point back so it does not cut a mention token in two.
 * @param {string} text
 * @param {number} splitAt - proposed index (text before it goes into the chunk)
 * @returns {number} splitAt, or the start of the token it would cut (if > 0)
 */
export function avoidSplittingMention(text, splitAt) {
  MENTION_RE.lastIndex = 0;
  let m;
  while ((m = MENTION_RE.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (start >= splitAt) break;
    if (splitAt < end) return start > 0 ? start : splitAt;
  }
  return splitAt;
}

/** "id:device@domain" -> "id@domain"; other values unchanged. */
export function bareJid(jid) {
  if (typeof jid !== 'string') return jid;
  return jid.replace(/^([^:@]+):\d+@/, '$1@');
}

/**
 * JIDs @-mentioned in an inbound message (contextInfo.mentionedJid of any
 * message type), unique, in order.
 * @param {Object} message - Baileys msg.message
 * @returns {string[]}
 */
export function inboundMentionedJids(message) {
  const out = [];
  if (!message || typeof message !== 'object') return out;
  for (const value of Object.values(message)) {
    const list = value && typeof value === 'object' ? value.contextInfo?.mentionedJid : null;
    if (!Array.isArray(list)) continue;
    for (const jid of list) {
      const j = bareJid(jid);
      if (typeof j === 'string' && j && !out.includes(j)) out.push(j);
    }
  }
  return out;
}
