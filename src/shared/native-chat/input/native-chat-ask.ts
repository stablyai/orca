/* eslint-disable max-lines -- Why: async-question step lookup shares the aggregation filters that decide what is shown. */
import { nativeChatAskScanOrder } from './questions/native-chat-ask-order'
import { askOptionPreview } from './questions/native-chat-ask-option-preview'
import type {
  AskOption,
  AskPrompt,
  AskQuestion,
  InteractiveQuestionParser
} from './questions/native-chat-ask-types'
import { isInterruptedStatusMessage, type NativeChatMessage } from '../native-chat-types'
import {
  CODEX_ASYNC_QUESTION_TOOL,
  parseCodexAsyncQuestionsInput
} from './questions/codex-async-question-input'
import { OMP_ASK_TOOL, parseOmpAskFormInput } from './questions/omp-ask-form-input'
import {
  isDeliveredNativeChatUserMessage,
  isPendingNativeChatUserMessage,
  quotedByQueuedAnswer,
  withoutPendingQueuedAnswers
} from './questions/native-chat-ask-answer'

const QUESTION_TOOL_PARSERS = new Map<string, InteractiveQuestionParser>()

function parseCanonicalQuestionsInput(input: unknown): AskPrompt | null {
  if (!input || typeof input !== 'object' || !('questions' in input)) {
    return null
  }
  const rawQuestions = input.questions
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    return null
  }
  const questions: AskQuestion[] = []
  for (const raw of rawQuestions) {
    if (!raw || typeof raw !== 'object') {
      continue
    }
    const text = 'question' in raw && typeof raw.question === 'string' ? raw.question : ''
    const rawOptions = 'options' in raw ? raw.options : undefined
    const multiSelect =
      'multiSelect' in raw
        ? raw.multiSelect === true
        : ('multiple' in raw && raw.multiple === true) || ('multi' in raw && raw.multi === true)
    const options = parseOptions(rawOptions, multiSelect)
    if (text || options.length > 0) {
      questions.push({
        question: text,
        header: 'header' in raw && typeof raw.header === 'string' ? raw.header : undefined,
        multiSelect,
        options,
        ...(!multiSelect && askOptionsHavePreview(rawOptions) ? { hasPreviews: true } : {}),
        ...('required' in raw && raw.required === true ? { required: true } : {})
      })
    }
  }
  return questions.length > 0 ? { questions } : null
}

/** Claude only switches a single-select to its preview layout for a non-blank preview. */
export function askOptionsHavePreview(rawOptions: unknown): boolean {
  return Array.isArray(rawOptions) && rawOptions.some((option) => askOptionPreview(option) !== null)
}

function parseOptions(raw: unknown, multiSelect: boolean): AskOption[] {
  if (!Array.isArray(raw)) {
    return []
  }
  return raw
    .map((option): AskOption | null => {
      if (typeof option === 'string') {
        return { label: option }
      }
      if (
        option &&
        typeof option === 'object' &&
        'label' in option &&
        typeof option.label === 'string'
      ) {
        const preview = multiSelect ? null : askOptionPreview(option)
        return {
          label: option.label,
          description:
            'description' in option && typeof option.description === 'string'
              ? option.description
              : undefined,
          ...(preview ? { preview } : {}),
          ...('recommended' in option && option.recommended === true ? { recommended: true } : {})
        }
      }
      return null
    })
    .filter((option): option is AskOption => option !== null)
}

for (const name of ['AskUserQuestion', 'ask_user_question', 'askUserQuestion']) {
  QUESTION_TOOL_PARSERS.set(name, parseCanonicalQuestionsInput)
}

QUESTION_TOOL_PARSERS.set(CODEX_ASYNC_QUESTION_TOOL, parseCodexAsyncQuestionsInput)
QUESTION_TOOL_PARSERS.set(OMP_ASK_TOOL, parseOmpAskFormInput)

function parseToolInput(toolName: string | undefined, input: unknown): AskPrompt | null {
  const parser = toolName ? QUESTION_TOOL_PARSERS.get(toolName) : undefined
  return (parser ? parser(input) : null) ?? parseCanonicalQuestionsInput(input)
}

export function parseAskFromStatus(
  interactivePrompt: string | undefined | null,
  toolName?: string
): AskPrompt | null {
  if (!interactivePrompt) {
    return null
  }
  try {
    return parseToolInput(toolName, JSON.parse(interactivePrompt))
  } catch {
    return null
  }
}

/** Use live status’s registered-parser dispatch on tool input; decode Codex’s JSON-string arguments first. */
export function parseAskFromToolInput(
  toolName: string | undefined,
  input: unknown
): AskPrompt | null {
  return typeof input === 'string'
    ? parseAskFromStatus(input, toolName)
    : parseToolInput(toolName, input)
}

/** Newest question lacking its FIFO result; share live registered-parser/canonical-shape fallback so reconnects cannot drop visible asks. */
export function extractPendingAsk(messages: readonly NativeChatMessage[]): AskPrompt | null {
  const scan = scanPendingAsks(messages)
  return scan.blocking ?? aggregateAsyncQuestions(scan.contributors)
}

/** A structured chat's pending question from its messages: blocking ones arrive as journal
 *  prompts, so only those answered by an ordinary message are left to read here. */
export function extractPendingMessageReplyAsk(
  messages: readonly NativeChatMessage[]
): AskPrompt | null {
  return aggregateAsyncQuestions(scanPendingAsks(messages).contributors)
}

export type AsyncQuestionContributor = {
  sourceRowId: string
  /** Parsed async-call slot before dedupe, independent of unrelated blocks and question text. */
  callSlot: number
  timestamp: number | null
  questions: AskQuestion[]
  responseMode: 'message'
}

export type AsyncQuestionSourceScope =
  | { kind: 'journal'; agent: string | null; sessionId: string | null; epoch: string | null }
  | {
      kind: 'transcript'
      agent: string | null
      sessionId: string | null
      transcriptPath: string | null
    }

/** Shared source fields only; host/view routing still owns each local dismissal cache. */
export function asyncQuestionSourceScope(source: AsyncQuestionSourceScope): string {
  return source.kind === 'journal'
    ? JSON.stringify(['journal', source.agent, source.sessionId, source.epoch])
    : JSON.stringify(['transcript', source.agent, source.sessionId, source.transcriptPath])
}

// Canonical rows survive provider renumbering; definition edits do not create a new occurrence.
export function asyncQuestionOccurrenceId(
  sourceScope: string,
  contributor: AsyncQuestionContributor
): string {
  return JSON.stringify([
    'async-question',
    sourceScope,
    contributor.sourceRowId,
    contributor.callSlot
  ])
}

/** The newest row a shown async prompt draws from: Skip saves through it, never past what it showed. */
export function newestShownAsyncQuestionRow(
  contributors: readonly AsyncQuestionContributor[],
  sourceScope: string,
  prompt: AskPrompt | null
): string | undefined {
  const shown = new Set(prompt?.occurrenceIds)
  return contributors.findLast((contributor) =>
    shown.has(asyncQuestionOccurrenceId(sourceScope, contributor))
  )?.sourceRowId
}

export type AggregatedAsyncQuestions = {
  prompt: AskPrompt | null
  /** Zero-based step of the last shown call from the row; null when the row is not shown. */
  stepForRow: (rowId: string) => number | null
}

/** Queued texts hide questions an answer waiting in the queue already quotes; deleting that card brings them back. */
export function aggregateAsyncQuestionsWithSteps(
  contributors: readonly AsyncQuestionContributor[],
  sourceScope?: string,
  hiddenIds?: ReadonlySet<string>,
  queuedTexts: readonly string[] = []
): AggregatedAsyncQuestions {
  const questions: AskQuestion[] = []
  const occurrenceIds: string[] = []
  const rowQuestions = new Map<string, AskQuestion>()
  for (const contributor of contributors) {
    const id =
      sourceScope === undefined ? undefined : asyncQuestionOccurrenceId(sourceScope, contributor)
    if (id !== undefined && hiddenIds?.has(id)) {
      continue
    }
    if (contributor.questions.some((question) => quotedByQueuedAnswer(question, queuedTexts))) {
      continue
    }
    if (id !== undefined) {
      occurrenceIds.push(id)
    }
    for (const question of contributor.questions) {
      questions.push(question)
    }
    const first = contributor.questions[0]
    if (first) {
      rowQuestions.set(contributor.sourceRowId, first)
    }
  }
  const prompt: AskPrompt | null =
    questions.length > 0
      ? { questions, replyAsMessage: true, ...(sourceScope === undefined ? {} : { occurrenceIds }) }
      : null
  return {
    prompt,
    stepForRow: (rowId) => {
      const first = rowQuestions.get(rowId)
      if (!first || !prompt) {
        return null
      }
      const step = prompt.questions.indexOf(first)
      return step === -1 ? null : step
    }
  }
}

export function aggregateAsyncQuestions(
  contributors: readonly AsyncQuestionContributor[],
  sourceScope?: string,
  hiddenIds?: ReadonlySet<string>,
  queuedTexts: readonly string[] = []
): AskPrompt | null {
  return aggregateAsyncQuestionsWithSteps(contributors, sourceScope, hiddenIds, queuedTexts).prompt
}

export type PendingAskScan = {
  blocking: AskPrompt | null
  contributors: AsyncQuestionContributor[]
  answerPending?: true
}

export function scanPendingAsks(messages: readonly NativeChatMessage[]): PendingAskScan {
  const scanner = createPendingAskScanner()
  for (const message of nativeChatAskScanOrder(messages)) {
    scanner.append(message)
  }
  return scanner.current()
}

/** One source pass; current borrows the pending array without copying definitions on every append. */
export function createPendingAskScanner(): {
  append: (message: NativeChatMessage) => readonly AsyncQuestionContributor[]
  current: () => PendingAskScan
  interrupt: () => void
} {
  let pending: AskPrompt | null = null
  // Two counters track pending’s FIFO depth without retaining a queue entry per call.
  let outstanding = 0
  let pendingDepth = -1
  // Async questions await the person's message, not an orchestration notice from another agent.
  let contributors: AsyncQuestionContributor[] = []
  let answerPending = false
  const asyncSlots = new Map<string, number>()
  const asyncCallIds = new Set<string>()
  const resetBlocking = (): void => {
    outstanding = 0
    pendingDepth = -1
    pending = null
  }
  const interrupt = (): void => {
    resetBlocking()
    contributors = []
    answerPending = false
    asyncCallIds.clear()
  }
  const append = (message: NativeChatMessage): readonly AsyncQuestionContributor[] => {
    const accepted: AsyncQuestionContributor[] = []
    // Delivered human turns/interrupts abandon the uncorrelated FIFO, or orphan calls strand later asks (#11761).
    if (isDeliveredNativeChatUserMessage(message) || isInterruptedStatusMessage(message)) {
      interrupt()
    }
    if (isPendingNativeChatUserMessage(message)) {
      contributors = withoutPendingQueuedAnswers(contributors, message)
      // A held steer may wait out a long turn: like its queue card, it leaves unquoted questions open.
      answerPending = message.steers ? answerPending : contributors.length > 0
    }
    for (const block of message.blocks) {
      if (block.type === 'tool-call') {
        const parsed = QUESTION_TOOL_PARSERS.has(block.name)
          ? parseAskFromToolInput(block.name, block.input)
          : parseToolInput(block.name, block.input)
        if (parsed?.replyAsMessage) {
          // A duplicate outside the loaded window must not renumber this row's surviving siblings.
          const callSlot = asyncSlots.get(message.id) ?? 0
          asyncSlots.set(message.id, callSlot + 1)
          if (block.callId === undefined || !asyncCallIds.has(block.callId)) {
            const contributor: AsyncQuestionContributor = {
              sourceRowId: message.id,
              callSlot,
              timestamp: message.timestamp,
              questions: parsed.questions,
              responseMode: 'message'
            }
            contributors.push(contributor)
            answerPending = false
            accepted.push(contributor)
          }
          if (block.callId !== undefined) {
            asyncCallIds.add(block.callId)
          }
        } else if (parsed) {
          pending = parsed
          pendingDepth = outstanding
        }
        outstanding += 1
      } else if (block.type === 'tool-result' && outstanding > 0) {
        outstanding -= 1
        if (pendingDepth === 0) {
          pending = null
          pendingDepth = -1
        } else if (pendingDepth > 0) {
          pendingDepth -= 1
        }
      }
    }
    return accepted
  }
  return {
    append,
    interrupt,
    current: () => ({ blocking: pending, contributors, answerPending: answerPending || undefined })
  }
}

/** Prefers live status and consults transcript history only after its read settles. */
export function resolveNativeChatAsk(args: {
  liveAsk: AskPrompt | null
  messages: readonly NativeChatMessage[]
  transcriptSettled: boolean
  transcriptAsk?: AskPrompt | null
}): AskPrompt | null {
  return (
    args.liveAsk ??
    (args.transcriptSettled
      ? args.transcriptAsk === undefined
        ? extractPendingAsk(args.messages)
        : args.transcriptAsk
      : null)
  )
}
