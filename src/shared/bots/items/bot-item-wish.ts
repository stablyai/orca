// A wish: a member asks for a change to the bot's soul or memory, and the bot's owner or a team admin
// decides. The item is a normal one in Needs you; this is what it carries besides.
import * as z from 'zod'
import { hostUnionArms, salvagedOptional } from '../../validation/zod-salvage'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { BotItem, BotItemActor } from './bot-items'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string

export type BotItemWishFile = 'soul' | 'memory'

/** Whole lines, `\n` between them: an empty `old` adds, an empty `next` removes. */
export type BotItemWishEdit = { old: string; next: string }

/** What the whole text was or is now, and what a yes makes or made of it. */
export type BotItemWishText = { before: string; after: string }

export type BotItemWishKind = 'add' | 'change' | 'remove'

export type BotItemWishView = {
  file: BotItemWishFile
  kind: BotItemWishKind
  /** Lines the change touches. */
  lines: number
  /** The bot's one sentence on what the person wants. */
  why: string
  /** Only in the item's own view; absent while the text no longer has the lines to change. */
  text?: BotItemWishText
  /** Who pressed, and what; absent while it waits, and when it closed without a press. */
  decided?: { yes: boolean; by: BotItemActor }
}

const lineCount = (text: string): number => (text === '' ? 0 : text.split('\n').length)

export function botItemWishShape(
  edits: readonly BotItemWishEdit[]
): Pick<BotItemWishView, 'kind' | 'lines'> {
  return {
    kind: edits.every(({ next }) => next === '')
      ? 'remove'
      : edits.every(({ old }) => old === '')
        ? 'add'
        : 'change',
    lines: edits.reduce((sum, { old, next }) => sum + Math.max(lineCount(old), lineCount(next)), 0)
  }
}

const FILES = hostUnionArms<BotItemWishFile>({ soul: true, memory: true })
const KINDS = hostUnionArms<BotItemWishKind>({ add: true, change: true, remove: true })

export function botItemWishSchema(
  actor: z.ZodType<BotItemActor, unknown>
): z.ZodType<BotItemWishView, unknown> {
  return lazyZodSchema(() =>
    z.looseObject({
      file: z.enum(FILES),
      kind: z.enum(KINDS),
      lines: z.number(),
      why: z.string(),
      text: salvagedOptional('text', z.looseObject({ before: z.string(), after: z.string() })),
      decided: salvagedOptional('decided', z.looseObject({ yes: z.boolean(), by: actor }))
    })
  )
}

export function botItemWishFileName(file: BotItemWishFile, t: Translate): string {
  return file === 'soul' ? t('bots.items.wish.soul', 'Soul') : t('bots.items.wish.memory', 'Memory')
}

/** An item's title among others, where a wish says what it would change. */
export function botItemListTitle(item: Pick<BotItem, 'title' | 'wish'>, t: Translate): string {
  return item.wish
    ? t('bots.items.wish.title', '{{file}}: {{title}}', {
        file: botItemWishFileName(item.wish.file, t),
        title: item.title
      })
    : item.title
}

/** The question a wish asks. */
export function botItemWishQuestion(
  { file, kind, lines }: Pick<BotItemWishView, 'file' | 'kind' | 'lines'>,
  t: Translate
): string {
  if (file === 'memory' && kind !== 'change') {
    return kind === 'add'
      ? t('bots.items.wish.askRemember', 'Remember this?')
      : t('bots.items.wish.askForget', 'Forget this?')
  }
  const several = { count: lines }
  switch (kind) {
    case 'add':
      return lines === 1
        ? t('bots.items.wish.askAdd', 'Add this line?')
        : t('bots.items.wish.askAddSeveral', 'Add these {{count}} lines?', several)
    case 'remove':
      return lines === 1
        ? t('bots.items.wish.askRemove', 'Remove this line?')
        : t('bots.items.wish.askRemoveSeveral', 'Remove these {{count}} lines?', several)
    case 'change':
      return lines === 1
        ? t('bots.items.wish.askChange', 'Change this line?')
        : t('bots.items.wish.askChangeSeveral', 'Change these {{count}} lines?', several)
  }
}
