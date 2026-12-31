// Privacy rule 7: the AI gets the conversation, never the name or number as fields, and phone numbers inside
// messages are masked. The customer's own name, which our templates put in messages, is masked too.
import { NO_NAME } from '../lib/engine';

const PHONE = /\+?[0-9٠-٩۰-۹](?:[\s\-().]*[0-9٠-٩۰-۹]){6,}/g;
export const NAME_MARK = '[اسم العميل]';
export const PHONE_MARK = '[رقم]';

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(word)}(?![\\p{L}\\p{N}])`, 'gu');

export function maskText(text: string, name?: string, options: { firstName?: boolean } = {}): string {
  let out = text.replace(PHONE, PHONE_MARK);
  if (!name || name === NO_NAME) return out;
  const full = name.trim();
  if (full.length >= 2) out = out.replace(wholeWord(full), NAME_MARK);
  const first = full.split(/\s+/)[0]!;
  if (options.firstName && first !== full && first.length >= 3) out = out.replace(wholeWord(first), NAME_MARK);
  return out;
}

/** Puts the name back into a reply that echoes the mark; a masked number is simply removed. */
export function unmaskReply(text: string, name: string): string {
  return text
    .replaceAll(NAME_MARK, name === NO_NAME ? '' : name)
    .replaceAll(PHONE_MARK, '')
    .replace(/ +([،,؟?.!])/g, '$1')
    .replace(/ {2,}/g, ' ')
    .trim();
}
