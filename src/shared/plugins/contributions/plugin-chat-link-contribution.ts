import { z, type RefinementCtx } from 'zod'
import { errorMessage } from '../../errors/error-message'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import { PLUGIN_DECLARATIVE_TONES } from '../declarative/plugin-declarative-prop-schemas'

/** First release that reads `contributes.chatLinks` and `orca.chatLinks.handle`. */
export const PLUGIN_CHAT_LINKS_SINCE = '1.4.317'
const SINCE = PLUGIN_CHAT_LINKS_SINCE

export const PLUGIN_CHAT_LINK_LIMIT = 16
export const PLUGIN_CHAT_LINK_PATTERN_MAX_LENGTH = 120
/** Links one rendered block of chat text may carry, across every plugin. */
export const PLUGIN_CHAT_LINK_MATCH_LIMIT = 100
/** Texts one `resolve` asks about. */
export const PLUGIN_CHAT_LINK_RESOLVE_LIMIT = 100
export const PLUGIN_CHAT_LINK_TEXT_MAX_LENGTH = 64

const REPEATS = /^(?:[*+]|\{(\d+)(?:(,)(\d*))?\})/

/**
 * Why a subset: the pattern runs over every chat message as it streams, so it must not backtrack
 * catastrophically. Refused: lookaround, backreferences, anchors, and a repeated group that holds
 * a quantifier or an alternation (`(a+)+`, `(a|ab)*`).
 */
export function pluginChatLinkPatternProblem(source: string): string | null {
  try {
    new RegExp(source, 'u')
  } catch (error) {
    return `is not a valid regular expression: ${errorMessage(error)}`
  }
  if (new RegExp(`^(?:${source})$`, 'u').test('')) {
    return 'must not match empty text'
  }
  const groups: { quantified: boolean; alternation: boolean }[] = [
    { quantified: false, alternation: false }
  ]
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    const top = groups.at(-1)!
    if (char === '\\') {
      const next = source[i + 1] ?? ''
      if (/[1-9k]/.test(next)) {
        return 'must not use backreferences'
      }
      i += next === 'p' || next === 'P' ? source.indexOf('}', i) - i : 1
      continue
    }
    if (char === '[') {
      for (i++; i < source.length && source[i] !== ']'; i++) {
        if (source[i] === '\\') {
          i++
        }
      }
      continue
    }
    if (char === '^' || char === '$') {
      return 'must not use anchors; Orca matches whole words itself'
    }
    if (char === '(') {
      if (/^\(\?(?:=|!|<=|<!)/.test(source.slice(i))) {
        return 'must not use lookahead or lookbehind'
      }
      groups.push({ quantified: false, alternation: false })
      continue
    }
    if (char === '|') {
      top.alternation = true
      continue
    }
    if (char === ')') {
      const group = groups.pop()!
      const parent = groups.at(-1)!
      const repeat = REPEATS.exec(source.slice(i + 1))
      const repeats =
        repeat !== null &&
        (repeat[1] === undefined || Number(repeat[2] ? repeat[3] || Infinity : repeat[1]) > 1)
      if (repeats && (group.quantified || group.alternation)) {
        return 'must not repeat a group that holds a quantifier or an alternation'
      }
      parent.quantified ||= group.quantified || repeat !== null || source[i + 1] === '?'
      continue
    }
    if (char === '*' || char === '+' || char === '?' || char === '{') {
      top.quantified = true
    }
  }
  return null
}

const patternSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(PLUGIN_CHAT_LINK_PATTERN_MAX_LENGTH)
    .superRefine((source, ctx) => {
      const problem = pluginChatLinkPatternProblem(source)
      if (problem) {
        ctx.addIssue({ code: 'custom', message: `pattern ${problem}` })
      }
    })
)

export const pluginChatLinkContributionSchema = lazyZodSchema(() =>
  z
    .object({
      id: pluginIdSchema.meta(
        pluginFieldDoc(
          "Link id, unique among this plugin's chat links; `orca.chatLinks.handle` names it.",
          SINCE,
          ['question']
        )
      ),
      pattern: patternSchema.meta(
        pluginFieldDoc(
          'JavaScript regular expression (`u` flag) for the text that becomes a link, matched as a whole word in chat messages outside code and existing links. No anchors, lookaround, backreferences, or repeated groups that hold a quantifier or alternation.',
          SINCE,
          ['Q\\d{1,5}']
        )
      ),
      title: safePluginDisplayText(z.string().max(64))
        .optional()
        .meta(pluginFieldDoc('What the links stand for, shown on the plugin page.', SINCE))
    })
    .strict()
    .meta({
      id: 'ChatLinkContribution',
      description:
        "Text in agent chat messages that becomes a link the plugin's worker answers: a card on hover, an action on click. Requires `main` and the `trusted-worker` execution profile."
    })
)

export type PluginChatLinkContribution = z.infer<typeof pluginChatLinkContributionSchema>

export function validatePluginChatLinks(
  contributes: { chatLinks: readonly { id: string }[] },
  ctx: RefinementCtx
): void {
  const ids = new Set<string>()
  for (const [index, link] of contributes.chatLinks.entries()) {
    if (ids.has(link.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'chatLinks', index],
        message: `duplicate chatLinks id: ${link.id}`
      })
    }
    ids.add(link.id)
  }
}

// ---- What the worker answers ----

const line = (max: number) => z.string().max(max)

export const pluginChatLinkCardSchema = lazyZodSchema(() =>
  z.strictObject({
    title: line(160),
    /** A short state line under the title, such as `waiting · asked 2 h ago`. */
    subtitle: line(160).optional(),
    text: line(2000).optional(),
    /** Options listed under the text, one per line, before the buttons. */
    items: z.array(line(300)).max(8).optional(),
    tone: z.enum(PLUGIN_DECLARATIVE_TONES).optional(),
    buttons: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(64),
          label: line(64).min(1),
          primary: z.boolean().optional()
        })
      )
      .max(6)
      .optional(),
    /** Shown under the buttons, for example after one was pressed. */
    note: line(300).optional()
  })
)
export type PluginChatLinkCard = z.infer<typeof pluginChatLinkCardSchema>

export const pluginChatLinkActionSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('none') }),
    z.strictObject({
      kind: z.literal('panel'),
      panel: pluginIdSchema,
      /** Delivered to the panel as `orca.chatLinks.onReveal(payload)` once it is open. */
      reveal: z.json().optional()
    }),
    z.strictObject({
      kind: z.literal('url'),
      url: z
        .string()
        .max(4096)
        .refine((url) => /^https?:\/\//i.test(url), 'must be an http or https URL')
    }),
    z.strictObject({
      kind: z.literal('file'),
      /** Absolute path on the chat's host. */
      path: z.string().min(1).max(4096),
      line: z.number().int().min(1).optional()
    })
  ])
)
export type PluginChatLinkAction = z.infer<typeof pluginChatLinkActionSchema>

export const pluginChatLinkPressResultSchema = lazyZodSchema(() =>
  z.strictObject({
    card: pluginChatLinkCardSchema.nullable().optional(),
    message: line(300).optional()
  })
)
export type PluginChatLinkPressResult = z.infer<typeof pluginChatLinkPressResultSchema>

export const PLUGIN_CHAT_LINK_REQUEST_KINDS = ['resolve', 'card', 'open', 'press'] as const
export type PluginChatLinkRequestKind = (typeof PLUGIN_CHAT_LINK_REQUEST_KINDS)[number]

/** renderer → main → worker (`chatLink.request`). */
export const pluginChatLinkRequestSchema = lazyZodSchema(() =>
  z.strictObject({
    link: pluginIdSchema,
    kind: z.enum(PLUGIN_CHAT_LINK_REQUEST_KINDS),
    text: z.string().min(1).max(PLUGIN_CHAT_LINK_TEXT_MAX_LENGTH).optional(),
    texts: z
      .array(z.string().min(1).max(PLUGIN_CHAT_LINK_TEXT_MAX_LENGTH))
      .max(PLUGIN_CHAT_LINK_RESOLVE_LIMIT)
      .optional(),
    button: z.string().min(1).max(64).optional(),
    /** The chat's workspace, when it has one. */
    workspaceId: z.string().max(1024).nullable().optional()
  })
)
export type PluginChatLinkRequest = z.infer<typeof pluginChatLinkRequestSchema>

/** What main answers a chat, checked so a renderer never draws a worker's raw answer. */
export type PluginChatLinkAnswer =
  | { kind: 'resolve'; known: string[] | null }
  | { kind: 'card'; card: PluginChatLinkCard | null }
  | { kind: 'open'; action: PluginChatLinkAction }
  | { kind: 'press'; result: PluginChatLinkPressResult }
