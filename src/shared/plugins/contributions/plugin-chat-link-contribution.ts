import { z, type RefinementCtx } from 'zod'
import { errorMessage } from '../../errors/error-message'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import { PLUGIN_DECLARATIVE_TONES } from '../declarative/plugin-declarative-prop-schemas'

/** First release that reads `contributes.chatLinks` and `orca.chatLinks.handle`. */
export const PLUGIN_CHAT_LINKS_SINCE = '1.4.328'
const SINCE = PLUGIN_CHAT_LINKS_SINCE

export const PLUGIN_CHAT_LINK_LIMIT = 16
export const PLUGIN_CHAT_LINK_PATTERN_MAX_LENGTH = 120
/** Links one rendered block of chat text may carry, across every plugin. */
export const PLUGIN_CHAT_LINK_MATCH_LIMIT = 100
/** Texts one `resolve` asks about. */
export const PLUGIN_CHAT_LINK_RESOLVE_LIMIT = 100
export const PLUGIN_CHAT_LINK_TEXT_MAX_LENGTH = 64

/** Longest text a pattern may match; longer matches are never links anyway. */
const PATTERN_MAX_MATCH = PLUGIN_CHAT_LINK_TEXT_MAX_LENGTH
/** Upper bound on backtracking steps per start position: choice paths × atoms one path tries. */
const PATTERN_MAX_WORK = 2000

/** `steps` counts zero-width atoms and groups too, which cost time without adding to `length`. */
type PatternCost = { paths: number; length: number; steps: number }

class PatternRefused extends Error {}

const ZERO_WIDTH_ESCAPES = new Set(['b', 'B'])
/** Escapes longer than `\` + one character, by the character after `\`: `\xHH`, `\uHHHH`, `\cX`. */
const FIXED_ESCAPE_LENGTH: Readonly<Record<string, number>> = { x: 4, u: 6, c: 3 }

/**
 * The escape at `at`: where it ends and the most UTF-16 units it matches, which is what the
 * matcher's length limit counts. A character outside the BMP takes two.
 */
function escapeAt(source: string, at: number): { units: number; end: number } {
  const next = source[at + 1] ?? ''
  const braced = (next === 'p' || next === 'P' || next === 'u') && source[at + 2] === '{'
  // Why whole: `\x31` is one character; counting `3` and `1` as atoms would inflate the cost.
  let end = braced ? source.indexOf('}', at) + 1 : at + (FIXED_ESCAPE_LENGTH[next] ?? 2)
  let wide = /[DWSpP]/.test(next)
  if (next === 'u' && braced) {
    wide = Number.parseInt(source.slice(at + 3, end - 1), 16) > 0xffff
  } else if (/^\\u[dD][89abAB][\da-fA-F]{2}\\u[dD][c-fC-F][\da-fA-F]{2}/.test(source.slice(at))) {
    // Why: under `u` a surrogate pair is one atom, so a quantifier repeats both halves.
    wide = true
    end = at + 12
  }
  return { units: ZERO_WIDTH_ESCAPES.has(next) ? 0 : wide ? 2 : 1, end }
}

/** The `[…]` class at `at`; a negated one can always take a character outside the BMP. */
function classAt(source: string, at: number): { units: number; end: number } {
  let wide = source[at + 1] === '^'
  let i = at + 1
  while (i < source.length && source[i] !== ']') {
    if (source[i] === '\\') {
      const escape = escapeAt(source, i)
      wide ||= escape.units === 2
      i = escape.end
    } else {
      const units = String.fromCodePoint(source.codePointAt(i) ?? 0).length
      wide ||= units === 2
      i += units
    }
  }
  return { units: wide ? 2 : 1, end: i + 1 }
}

/**
 * Why bounded quantifiers only: with no `*`, `+` or `{m,}` the regex has a finite choice tree, so
 * the steps one start position can take are at most (choice paths × atoms per path), whatever
 * the text. That bound is computed here and capped, which rules out catastrophic backtracking (nested,
 * adjacent or alternated repeats) by construction rather than by listing bad shapes.
 */
function patternCost(source: string): PatternCost {
  let i = 0
  const refuse = (message: string): never => {
    throw new PatternRefused(message)
  }
  const atom = (): PatternCost => {
    const char = source[i]
    if (char === '^' || char === '$') {
      refuse('must not use anchors; Orca matches whole words itself')
    }
    if (char === '[') {
      const found = classAt(source, i)
      i = found.end
      return { paths: 1, length: found.units, steps: 1 }
    }
    if (char === '\\') {
      if (/[1-9k]/.test(source[i + 1] ?? '')) {
        refuse('must not use backreferences')
      }
      const escape = escapeAt(source, i)
      i = escape.end
      return { paths: 1, length: escape.units, steps: 1 }
    }
    if (char === '(') {
      i++
      if (/^\?(?:=|!|<=|<!)/.test(source.slice(i))) {
        refuse('must not use lookahead or lookbehind')
      }
      if (source.startsWith('?:', i)) {
        i += 2
      } else if (source.startsWith('?<', i)) {
        i = source.indexOf('>', i) + 1
      }
      const inner = alternation()
      i++
      return { ...inner, steps: inner.steps + 1 }
    }
    const units = String.fromCodePoint(source.codePointAt(i) ?? 0).length
    i += units
    return { paths: 1, length: char === '.' ? 2 : units, steps: 1 }
  }
  const quantified = (): PatternCost => {
    const base = atom()
    const char = source[i]
    let min = 1
    let max = 1
    if (char === '*' || char === '+') {
      refuse('must use bounded quantifiers such as `?` or `{1,5}`, not `*` or `+`')
    } else if (char === '?') {
      min = 0
      i++
    } else if (char === '{') {
      const repeat = /^\{(\d+)(?:(,)(\d*))?\}/.exec(source.slice(i))
      if (repeat) {
        if (repeat[2] && !repeat[3]) {
          refuse('must use bounded quantifiers such as `{1,5}`, not `{m,}`')
        }
        min = Number(repeat[1])
        max = repeat[2] ? Number(repeat[3]) : min
        i += repeat[0].length
      }
    }
    if (char === '?' || char === '{') {
      i += source[i] === '?' ? 1 : 0
    }
    let paths = 0
    for (let count = min; count <= max && paths <= PATTERN_MAX_WORK; count++) {
      paths += base.paths ** count
    }
    return { paths, length: base.length * max, steps: base.steps * max }
  }
  const sequence = (): PatternCost => {
    const cost = { paths: 1, length: 0, steps: 0 }
    while (i < source.length && source[i] !== '|' && source[i] !== ')') {
      const part = quantified()
      cost.paths = Math.min(cost.paths * part.paths, PATTERN_MAX_WORK + 1)
      cost.length += part.length
      cost.steps += part.steps
    }
    return cost
  }
  const alternation = (): PatternCost => {
    const cost = sequence()
    while (source[i] === '|') {
      i++
      const branch = sequence()
      cost.paths = Math.min(cost.paths + branch.paths, PATTERN_MAX_WORK + 1)
      cost.length = Math.max(cost.length, branch.length)
      cost.steps = Math.max(cost.steps, branch.steps)
    }
    return cost
  }
  return alternation()
}

/**
 * Why a subset: the pattern runs on the renderer thread over every chat message as it streams, so
 * its work per position must be small and bounded. Refused: unbounded quantifiers, lookaround,
 * backreferences, anchors, matches longer than 64 UTF-16 units, and patterns whose choice paths ×
 * longest match exceed a small budget.
 */
export function pluginChatLinkPatternProblem(source: string): string | null {
  // Why first: zod still refines an over-long string, and deep nesting overflows the parser below.
  if (source.length > PLUGIN_CHAT_LINK_PATTERN_MAX_LENGTH) {
    return `must be at most ${PLUGIN_CHAT_LINK_PATTERN_MAX_LENGTH} characters`
  }
  try {
    new RegExp(source, 'u')
  } catch (error) {
    return `is not a valid regular expression: ${errorMessage(error)}`
  }
  let cost: PatternCost
  try {
    cost = patternCost(source)
  } catch (error) {
    if (error instanceof PatternRefused) {
      return error.message
    }
    throw error
  }
  if (cost.length > PATTERN_MAX_MATCH) {
    return `must not match more than ${PATTERN_MAX_MATCH} UTF-16 units`
  }
  if (cost.paths * cost.steps > PATTERN_MAX_WORK) {
    return 'has too many ways to match; use fewer optional parts or smaller ranges'
  }
  // Why last: this runs the pattern, so its cost must already be known to be small.
  if (new RegExp(`^(?:${source})$`, 'u').test('')) {
    return 'must not match empty text'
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
      // Why the length test: `.max` has already reported an over-long one.
      if (problem && source.length <= PLUGIN_CHAT_LINK_PATTERN_MAX_LENGTH) {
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
          'JavaScript regular expression (`u` flag) for the text that becomes a link, matched as a whole word in chat messages outside code and existing links. Only bounded quantifiers (`?`, `{n}`, `{m,n}`); no anchors, lookaround or backreferences; at most 64 UTF-16 code units per match (`.`, `[^…]`, `\\D`, `\\W`, `\\S`, `\\p{…}` and characters outside the BMP count as two) and a small number of ways to match.',
          SINCE,
          ['Q\\d{1,5}']
        )
      ),
      title: safePluginDisplayText(z.string().max(64))
        .optional()
        .meta(
          pluginFieldDoc(
            'What the links stand for, for people reading the manifest; Orca does not show it yet.',
            SINCE
          )
        )
    })
    .strict()
    .meta({
      id: 'ChatLinkContribution',
      description:
        "Text in agent chat messages that becomes a link the plugin's worker answers: a card on hover, an action on click. Requires `main` and the `trusted-worker` execution profile. Handlers get the chat's `workspaceId` only with the `workspace:read` capability, else null."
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
