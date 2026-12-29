// An agent's Needs you question: one normal comment with its body (`--comment`), its question lines
// (`--ask`, once per decision) and each one's quick replies (`--option`, `--recommended`). The owner
// answers with a quick reply or in their own words, as a plain comment.
// Hosts keep the waiting ask that pairing works out from what this file reads, writes or limits: any change
// to it bumps WAITING_ASK_RULES (src/main/bots/items/bot-item-waiting-ask-keep.ts).
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { firstMarkdownPlainLine } from '../../markdown/markdown-plain-line'
import { parseNativeChatVisualDirectiveLine } from '../../native-chat/visuals/native-chat-visual-directive'
import { BOT_ITEM_LIMITS } from './bot-items'

export const BOT_ITEM_ASK_LIMITS = {
  questions: 5,
  options: 8,
  prompt: 500,
  label: 150,
  detail: 500
} as const

const L = BOT_ITEM_ASK_LIMITS

function distinct(values: readonly string[]): boolean {
  return new Set(values).size === values.length
}

const OptionSchema = lazyZodSchema(() =>
  z.object({
    label: z.string().trim().min(1, 'An option needs its label.').max(L.label),
    detail: z.string().trim().max(L.detail).optional()
  })
)

const QuestionSchema = lazyZodSchema(() =>
  z
    .object({
      prompt: z.string().trim().min(1, 'A decision needs its question.').max(L.prompt),
      options: z.array(OptionSchema).max(L.options, `A decision takes up to ${L.options} options.`),
      /** Index into `options`. */
      recommended: z.number().int().min(0).optional(),
      /** Pick several: every pick posts in one reply. */
      multi: z.boolean().optional()
    })
    .refine(
      (question) =>
        question.recommended === undefined || question.recommended < question.options.length,
      'The recommended option is not one of its options.'
    )
    .refine(
      (question) => distinct(question.options.map((option) => option.label)),
      'Each option of a decision needs its own label.'
    )
)

export const BotItemAskSchema = lazyZodSchema(() =>
  z.object({
    /** The agent's own words around the decisions (`--comment`). */
    context: z.string().trim().max(BOT_ITEM_LIMITS.text).optional(),
    questions: z
      .array(QuestionSchema)
      .min(1)
      .max(L.questions, `An ask takes up to ${L.questions} decisions.`)
      .refine(
        (questions) => distinct(questions.map((question) => question.prompt)),
        'Each decision needs its own question.'
      )
  })
)

export type BotItemAsk = z.infer<typeof BotItemAskSchema>

// Older builds pair answers by the head this writes, so it keeps the link pass, the `**`/`__` pass and
// the single `*`/`_` pass from before #63060, its single-backtick code-span pass (previews read
// CommonMark spans), and its strip of one leading block mark (previews strip nested ones).
const HEAD_SINGLE_EMPHASIS = /(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_](?=[^\w*]|$)/g

function headInline(line: string): string {
  return line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(HEAD_SINGLE_EMPHASIS, '$1$2')
}

function headCodeSpans(line: string, onCodeSpan: (code: string) => string): string {
  return line.replace(/`([^`]*)`/g, (_, code: string) => onCodeSpan(code))
}

function headBlockMarks(line: string): string {
  return line.replace(/^(#{1,6}|>|[-*+]|\d+[.)])(?:\s+|$)/, '')
}

/** A question's first line with words, as plain words, for a one-line row and as the head of its
 *  "Question → answer" lines, so a question the agent wrote in Markdown reads cleanly there. */
export function botItemQuestionLine(text: string): string {
  return firstMarkdownPlainLine(text, {
    inline: headInline,
    codeSpans: headCodeSpans,
    blockMarks: headBlockMarks
  })
}

/** Display-only counterpart to `botItemQuestionLine`: returns a leading visual directive's literal
 *  title (or filename) without Markdown stripping, keeping durable answer-line heads untouched. */
export function botItemQuestionDisplayLine(text: string): string {
  for (const line of text.split('\n')) {
    const visual = parseNativeChatVisualDirectiveLine(line)
    const value = visual ? (visual.title ?? visual.file) : botItemQuestionLine(line)
    if (value) {
      return value
    }
  }
  return ''
}

/** Every way a question's first line has been written in "Question → answer" lines: this build's, then
 *  the one builds before #47963 wrote (code-span contents lost their marks), which old answers, drafts
 *  and older phones and servers still hold. */
export function botItemQuestionLeads(text: string): string[] {
  const first = text.split('\n').find((line) => line.trim().length > 0) ?? ''
  const legacy = headInline(first.trim().replace(/^(#{1,6}|>|[-*+]|\d+[.)])\s+/, ''))
    .replace(/`([^`]*)`/g, '$1')
    .trim()
  const line = botItemQuestionLine(text)
  return legacy && legacy !== line ? [line, legacy] : [line]
}

/** The ask a stored question event carries (written by v1.4.265 hosts), or null. */
export function botItemAskOf(data: Record<string, unknown>): BotItemAsk | null {
  const parsed = BotItemAskSchema.safeParse(data.ask)
  return parsed.success ? parsed.data : null
}

/** The ask as plain text, for the question comment's `text` (what readers without the ask show): the
 *  context, then each decision and its options. */
export function botItemAskText(ask: BotItemAsk): string {
  const decisions = ask.questions.map((question, index) => {
    const head = ask.questions.length > 1 ? `${index + 1}. ${question.prompt}` : question.prompt
    const options = question.options.map((option, at) => {
      const recommended = question.recommended === at ? ' (recommended)' : ''
      const detail = option.detail ? `: ${option.detail}` : ''
      return `   - ${option.label}${recommended}${detail}`
    })
    return [head, ...options].join('\n')
  })
  return [ask.context?.trim(), ...decisions].filter(Boolean).join('\n\n')
}

export type BotItemQuickReply = { label: string; detail?: string; recommended: boolean }

/** One question line of a Needs you comment, with its quick replies; `multi` takes several of them. */
export type BotItemDecision = { question: string; replies: BotItemQuickReply[]; multi?: true }

/** How a question comment reads: its body (`--comment`), then each question line (`--ask`) with its
 *  quick replies (`--option`). A comment with no ask is all body. */
export type BotItemQuestionShape = { body: string; decisions: BotItemDecision[] }

export function botItemQuestionShape(data: Record<string, unknown>): BotItemQuestionShape {
  const ask = botItemAskOf(data)
  if (!ask) {
    return { body: typeof data.text === 'string' ? data.text : '', decisions: [] }
  }
  return {
    body: ask.context ?? '',
    decisions: ask.questions.map((question) => ({
      question: question.prompt,
      replies: question.options.map((option, index) => ({
        label: option.label,
        ...(option.detail ? { detail: option.detail } : {}),
        recommended: question.recommended === index
      })),
      ...(question.multi ? { multi: true as const } : {})
    }))
  }
}

/** What a quick reply posts: its label, or with several questions, which one it answers too. */
export function botItemQuickReplyText(
  shape: BotItemQuestionShape,
  decision: BotItemDecision,
  reply: BotItemQuickReply
): string {
  return shape.decisions.length > 1
    ? `${botItemQuestionLine(decision.question)} → ${reply.label}`
    : reply.label
}

// Each ask's heads, worked out once: matching runs per line, per option, per question.
const headsByAsk = new WeakMap<readonly BotItemDecision[], readonly (readonly string[])[]>()

function askHeads(decisions: readonly BotItemDecision[]): readonly (readonly string[])[] {
  let heads = headsByAsk.get(decisions)
  if (!heads) {
    heads = decisions.map((decision) =>
      botItemQuestionLeads(decision.question).map((lead) => `${lead} →`)
    )
    headsByAsk.set(decisions, heads)
  }
  return heads
}

/** Per question of the ask, the "Question →" head `line` starts with, else undefined. An older build's
 *  head counts only when longer than every current head that matches, so one question's old head never
 *  takes a line another's current head names. */
export function botItemLineHeads(
  shape: BotItemQuestionShape,
  line: string
): (string | undefined)[] {
  const heads = askHeads(shape.decisions)
  const current = heads.map(([head]) => (line.startsWith(head) ? head : undefined))
  const longest = Math.max(0, ...current.map((head) => head?.length ?? 0))
  return heads.map(
    (older, index) =>
      current[index] ??
      older.slice(1).find((head) => head.length > longest && line.startsWith(head))
  )
}

/** A reply's lines, one per question it answers: a line two spaces in, or blank, goes on with the one above it. */
export function botItemReplyLines(text: string): string[] {
  return text.split(/\n(?! {2}|\n)/)
}

/** One of those lines as its owner wrote it, without the indent. */
export function botItemReplyLineText(line: string): string {
  return line.trim().replaceAll('\n  ', '\n')
}

/** Whether `text` is what question `index`'s quick reply posts, as this build or an older one wrote it. */
export function botItemIsQuickReplyText(
  shape: BotItemQuestionShape,
  index: number,
  reply: BotItemQuickReply,
  text: string
): boolean {
  if (shape.decisions.length <= 1) {
    return text === reply.label
  }
  if (!text.endsWith(` ${reply.label}`)) {
    return false
  }
  const heads = botItemLineHeads(shape, text)
  const head = heads[index]
  return (
    head !== undefined &&
    text === `${head} ${reply.label}` &&
    !heads.some((candidate) => candidate !== undefined && candidate.length > head.length)
  )
}

/** The quick replies an owner's reply picked for each question line, none where they wrote their own
 *  words: read from what a quick reply posts, or from the picks a v1.4.265 host recorded. */
export function botItemPickedReplies(
  shape: BotItemQuestionShape,
  reply: Record<string, unknown>
): BotItemQuickReply[][] {
  const text = typeof reply.text === 'string' ? reply.text.trim() : ''
  const recorded = Array.isArray(reply.decisions) ? reply.decisions : null
  // With several questions, one comment can answer each on its own line.
  const lines =
    shape.decisions.length > 1 ? botItemReplyLines(text).map(botItemReplyLineText) : [text]
  return shape.decisions.map((decision, index) => {
    const picks: unknown = recorded?.[index]?.picks
    if (Array.isArray(picks)) {
      // A pick-several decision kept every pick.
      return decision.replies.filter((_, at) => picks.includes(at))
    }
    const quick = decision.replies.filter((option) =>
      lines.some((line) => botItemIsQuickReplyText(shape, index, option, line))
    )
    return quick.length > 0 || !decision.multi ? quick : multiPicks(shape, index, lines)
  })
}

/** A pick-several question's checked labels (in agent order) plus any typed words, joined by ", ". */
export function botItemPicksText(
  replies: readonly BotItemQuickReply[],
  checked: ReadonlySet<string>,
  other?: string
): string {
  const parts = replies.filter((reply) => checked.has(reply.label)).map((reply) => reply.label)
  const extra = other?.trim()
  if (extra) {
    parts.push(extra)
  }
  return parts.join(', ')
}

/** Splits a held pick-several answer back into its checked option labels and any trailing Other… words. */
export function botItemSplitMultiAnswer(
  replies: readonly BotItemQuickReply[],
  answer: string
): { labels: Set<string>; other: string } {
  const words = answer.trim()
  if (!words) {
    return { labels: new Set(), other: '' }
  }
  const exact = pickedOptions(replies, words)
  if (exact) {
    return { labels: new Set(exact.map((option) => option.label)), other: '' }
  }
  const labels = new Set<string>()
  let at = 0
  let from = 0
  while (from < replies.length) {
    let best = -1
    for (let i = from; i < replies.length; i++) {
      const { label } = replies[i]!
      if (
        words.startsWith(`${label}, `, at) &&
        (best === -1 || label.length > replies[best]!.label.length)
      ) {
        best = i
      }
    }
    if (best === -1) {
      break
    }
    labels.add(replies[best]!.label)
    at += replies[best]!.label.length + 2
    from = best + 1
  }
  return { labels, other: words.slice(at) }
}

/** A pick-several line's picks sent as one answer, "A, B" (what botItemAnswersText writes for them). */
function multiPicks(
  shape: BotItemQuestionShape,
  index: number,
  lines: readonly string[]
): BotItemQuickReply[] {
  const decision = shape.decisions[index]!
  const headOf = (at: string): string | undefined => botItemLineHeads(shape, at)[index]
  const line = shape.decisions.length > 1 ? lines.find((at) => headOf(at)) : lines[0]
  const head = line === undefined ? undefined : headOf(line)
  const words = (head ? line?.slice(head.length).trim() : line) ?? ''
  const picks = words ? pickedOptions(decision.replies, words) : null
  return picks ? decision.replies.filter((option) => picks.includes(option)) : []
}

/** `words` as distinct option labels joined by ", ", or null; prefers exact match, then agent order. */
function pickedOptions(
  options: readonly BotItemQuickReply[],
  words: string
): BotItemQuickReply[] | null {
  if (!words) {
    return null
  }
  const single = options.find((option) => option.label === words)
  if (single) {
    return [single]
  }
  const search = (ordered: boolean): BotItemQuickReply[] | null => {
    const dead = new Set<number>()
    const match = (at: number, from: number, mask: number): BotItemQuickReply[] | null => {
      const state = ordered ? (at << 8) | from : (at << 16) | mask
      if (dead.has(state)) {
        return null
      }
      for (let i = from; i < options.length; i++) {
        const bit = 1 << i
        if (!ordered && mask & bit) {
          continue
        }
        const option = options[i]!
        if (!words.startsWith(option.label, at)) {
          continue
        }
        const end = at + option.label.length
        if (end === words.length) {
          return [option]
        }
        if (words.startsWith(', ', end)) {
          const rest = match(end + 2, ordered ? i + 1 : 0, mask | bit)
          if (rest) {
            return [option, ...rest]
          }
        }
      }
      dead.add(state)
      return null
    }
    return match(0, 0, 0)
  }
  return search(true) ?? search(false)
}
