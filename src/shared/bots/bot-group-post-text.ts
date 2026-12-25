import type { BotGroup } from './bot-group-schema'

export type BotGroupComposerRoom = BotGroup & { legacyPunctuation?: boolean }

type PostText = string | { withMentionPunctuation: string }

/** Capture the preview's addressing rules. An older host must refuse a new-style address. */
export function botGroupPostText(text: string, room: BotGroupComposerRoom): PostText {
  return room.legacyPunctuation || !text.includes('@') ? text : { withMentionPunctuation: text }
}

export function botGroupPostWords(text: PostText): string {
  return typeof text === 'string' ? text : text.withMentionPunctuation
}
