/**
 * Text that must not go out to a client as is: a {{placeholder}} nobody
 * filled in, or a bracketed cue for the sender ("[Insert your name]",
 * "[hold date]", "[your proposal link]"). Used by the quick reply before it
 * sends (client/src/lib/quickReply.ts) and by email.send for quick reply
 * sends, which say so (server/routers.ts). Ordinary composer emails aren't
 * checked: the owner writes and reads those in full, and may mean brackets.
 *
 * A cue is any [ … ] made of words: at least one letter, and only letters,
 * numbers, spaces and everyday punctuation inside. Not a footnote ("[1]"), a
 * link written as [text](address), or an address or email in brackets.
 */
const PLACEHOLDER = /\{\{\s*\w+\s*\}\}/;
const BRACKETS = /\[([^[\]\n]{1,80})\]/g;
const WORDS = /^[\p{L}\p{N}\s'’\-–/&,.:;?!()]+$/u;

/** The first unfilled {{placeholder}} or [bracketed cue] in the text, else null. */
export function unfilledPlaceholder(text: string): string | null {
  const p = text.match(PLACEHOLDER);
  if (p) return p[0];
  for (const m of text.matchAll(BRACKETS)) {
    const inner = m[1].trim();
    if (!/\p{L}/u.test(inner) || !WORDS.test(inner)) continue;
    // [our menu](https://…) is a link, not a cue.
    if (text[(m.index ?? 0) + m[0].length] === "(") continue;
    if (/:\/\/|@|\bwww\./i.test(inner)) continue;
    return m[0];
  }
  return null;
}

/** What to say when a reply still has one: plain, and names what to change. */
export function unfilledPlaceholderProblem(found: string): string {
  return `Replace ${found} with the real details, or take it out, before sending.`;
}
