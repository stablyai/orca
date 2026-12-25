import { botGroupMentions, type BotGroupMention } from '../bot-group-mentions'

export type BotGroupMentionSegment =
  | { text: string; mention: false }
  | { text: string; mention: true; match: Exclude<BotGroupMention['match'], 'none'> }

/** Splits text at the `@Name` / `@everyone` mentions sending would read, quoted prose included;
 *  outside a group (`everyone` false) only the names. */
export function botGroupMentionSegments(
  text: string,
  names: readonly string[],
  everyone = true,
  punctuation = true
): BotGroupMentionSegment[] {
  const named = names.filter((name) => name.length > 0).map((name) => ({ id: name, name }))
  const segments: BotGroupMentionSegment[] = []
  let cursor = 0
  for (const { start, end, match } of botGroupMentions(text, named, [], undefined, punctuation)) {
    if (match === 'none' || (match === 'everyone' && !everyone)) {
      continue
    }
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), mention: false })
    }
    segments.push({ text: text.slice(start, end), mention: true, match })
    cursor = end
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), mention: false })
  }
  return segments
}
