import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  OptionalBoolean,
  OptionalFiniteNumber,
  OptionalString,
  requiredString
} from '../rpc-param-primitives'

type DispatchMutationMessageType = 'worker_done' | 'heartbeat' | 'escalation' | 'decision_gate'

export function isDispatchMutationMessageType(
  type: string | undefined
): type is DispatchMutationMessageType {
  return (
    type === 'worker_done' ||
    type === 'heartbeat' ||
    type === 'escalation' ||
    type === 'decision_gate'
  )
}

export function getLifecycleGroupRecipientError(type: DispatchMutationMessageType): string {
  return `${type} messages belong to one exact Dispatch and cannot target a group address.`
}

export const INTERRUPT_UNAVAILABLE = 'not available for this agent (delivered as normal mail)'

export type SendInterruptStatus =
  | 'stopped current turn'
  | 'stop requested'
  | typeof INTERRUPT_UNAVAILABLE

export function sendInterruptArgumentError(params: {
  type?: string
  to?: string
  on?: string
  onClient?: string
}): string | undefined {
  if (isDispatchMutationMessageType(params.type)) {
    return `--interrupt cannot be used with --type ${params.type}.`
  }
  if (params.on !== undefined || params.onClient !== undefined) {
    return '--interrupt targets a worker Dispatch (`--to dispatch:<id>`), not --on or --on-client peer mail.'
  }
  if (!params.to?.startsWith('dispatch:') || params.to.length <= 'dispatch:'.length) {
    return '--interrupt requires --to dispatch:<id>.'
  }
  return undefined
}

export const WORKER_DONE_BLANK_BODY_ERROR =
  'worker_done body is empty, so nothing was sent. Pass the completion summary with --body or --body-file.'

export const SEND_FOR_QUESTION_EMPTY_ERROR = '--for needs a message id.'

export function sendNewChatLaunchArgumentError(params: {
  agent?: string
  model?: string
  effort?: string
  chat?: string
  to?: string
  item?: string
  onClient?: string
  type?: string
}): string | undefined {
  if (params.agent === undefined && params.model === undefined && params.effort === undefined) {
    return undefined
  }
  if (params.onClient !== undefined) {
    return '--agent, --model, and --effort cannot be used with --on-client.'
  }
  if (params.item !== undefined) {
    return '--agent, --model, and --effort cannot be combined with --item; use --to bot:<name> --chat new.'
  }
  if (params.chat !== 'new') {
    return '--agent, --model, and --effort require --chat new.'
  }
  if (!params.to?.startsWith('bot:') || params.to.length <= 'bot:'.length) {
    return '--agent, --model, and --effort require --to bot:<name> with --chat new.'
  }
  if (params.type !== undefined && params.type !== 'handoff' && params.type !== 'question') {
    return '--agent, --model, and --effort require --type handoff or --type question with --chat new.'
  }
  return undefined
}

export const CheckParams = lazyZodSchema(() =>
  z
    .object({
      terminal: OptionalString,
      terminalPaneKey: OptionalString,
      unread: OptionalBoolean,
      peek: OptionalBoolean,
      // all skips mark-read; legacy clients encoded it as unread:false.
      all: OptionalBoolean,
      types: OptionalString,
      format: OptionalBoolean,
      // Why: one-release RPC compatibility only; the public CLI uses --format because no terminal input is injected.
      inject: OptionalBoolean,
      ack: OptionalString,
      compatibilityAck: OptionalString,
      compatibilityQuestionAck: OptionalString,
      compatibilityCliCommand: z.enum(['orca', 'orca-ide', 'orca-dev']).optional(),
      run: OptionalString,
      /** The worker Dispatch to read when the caller also coordinates a helper Run. */
      dispatch: OptionalString,
      wait: OptionalBoolean,
      timeoutMs: OptionalFiniteNumber
    })
    .superRefine((params, ctx) => {
      // Why: CLI encodes --peek as {peek:true, unread:false} for pre-peek runtimes, so that pair is one mode, not a conflict.
      const modes = [
        params.unread === true,
        params.peek === true,
        params.all === true || (params.unread === false && params.peek !== true)
      ].filter(Boolean)
      if (modes.length > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Choose at most one message read mode: --unread, --peek, or --all.'
        })
      }
      if (params.dispatch && params.run) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Choose either --dispatch or --run.'
        })
      }
    })
)

export const ReplyParams = lazyZodSchema(() =>
  z.object({
    id: requiredString('Missing --id'),
    body: requiredString('Missing --body').refine(
      (body) => body.trim().length > 0,
      'Missing --body'
    ),
    from: OptionalString,
    run: OptionalString,
    // Optional check: mail from a paired server always answers there.
    on: OptionalString
  })
)

export const InboxParams = lazyZodSchema(() =>
  z.object({
    limit: OptionalFiniteNumber,
    // One message, however old; the other filters still apply.
    id: OptionalString,
    // Filter inbox by handle to agree with check --all.
    terminal: OptionalString,
    // Only this Run's mail; a paired Orca's inbox is always narrowed to its Run.
    run: OptionalString,
    // Only worker questions no one has answered yet, even ones check already returned.
    pendingQuestions: OptionalBoolean
  })
)

export const ORCHESTRATION_PROGRESS_NOTE_MAX = 500

export const TaskCreateParams = lazyZodSchema(() =>
  z.object({
    spec: requiredString('Missing --spec'),
    taskTitle: OptionalString,
    displayName: OptionalString,
    deps: OptionalString,
    parent: OptionalString,
    callerTerminalHandle: OptionalString,
    run: OptionalString
  })
)

const TASK_LIST_STATUSES = [
  'pending',
  'ready',
  'dispatched',
  'completed',
  'failed',
  'blocked'
] as const
const TASK_LIST_STATUS_ERROR = `Invalid --status. Expected one of: ${TASK_LIST_STATUSES.join(', ')}.`

export const TaskListParams = lazyZodSchema(() =>
  z.object({
    status: z
      .enum(TASK_LIST_STATUSES, {
        error: TASK_LIST_STATUS_ERROR
      })
      .optional(),
    ready: OptionalBoolean,
    // Why: server-side truncation keeps --brief cheap over SSH/relay instead of shipping full specs the CLI throws away.
    brief: OptionalBoolean,
    run: OptionalString,
    callerTerminalHandle: OptionalString
  })
)

export const DispatchParams = lazyZodSchema(() =>
  z.object({
    task: requiredString('Missing --task'),
    // Why: --to is optional so --dry-run can preview without a target; the handler enforces presence before any side-effecting work.
    to: OptionalString,
    from: OptionalString,
    inject: OptionalBoolean,
    dryRun: OptionalBoolean,
    returnPreamble: OptionalBoolean,
    devMode: OptionalBoolean,
    run: OptionalString
  })
)

/** An Orca agent session id; the answer is its conversation's Orca session ID. */
export const SessionAddressParams = lazyZodSchema(() =>
  z.object({
    sessionId: requiredString('Missing sessionId')
  })
)

/** Resolve earlier-run mailbox handles through the message’s recorded sender pane. */
export const PartyLocationParams = lazyZodSchema(() =>
  z.object({
    address: requiredString('Missing address'),
    messageIds: z.array(z.string().min(1).max(256)).max(50).optional()
  })
)

/** A worker by any Dispatch it ran; follow-ups continue the same conversation. */
export const WorkerTranscriptParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing dispatch')
  })
)

export const DispatchShowParams = lazyZodSchema(() =>
  z.object({
    task: OptionalString,
    preamble: OptionalBoolean,
    from: OptionalString,
    devMode: OptionalBoolean
  })
)

export const BriefParams = lazyZodSchema(() =>
  z.object({
    dispatch: requiredString('Missing --dispatch'),
    devMode: OptionalBoolean
  })
)

export const AskParams = lazyZodSchema(() =>
  z
    .object({
      to: OptionalString,
      question: OptionalString,
      resume: OptionalString,
      options: OptionalString,
      timeoutMs: OptionalFiniteNumber,
      /** false records a new question and returns at once; omitted keeps the older waiting form. */
      wait: OptionalBoolean,
      from: OptionalString,
      run: OptionalString,
      compatibilityCliCommand: z.enum(['orca', 'orca-ide', 'orca-dev']).optional(),
      compatibilityWindowsCommand: z.enum(['orca', 'orca-ide']).optional()
    })
    .superRefine((params, ctx) => {
      if ((params.question ? 1 : 0) + (params.resume ? 1 : 0) !== 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Choose exactly one of --question or --resume.'
        })
      }
    })
)

export const ResetParams = lazyZodSchema(() =>
  z
    .object({
      all: OptionalBoolean,
      tasks: OptionalBoolean,
      messages: OptionalBoolean
    })
    .superRefine((params, ctx) => {
      const selectedScopeCount = [params.all, params.tasks, params.messages].filter(
        (scope) => scope === true
      ).length
      if (selectedScopeCount !== 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Choose exactly one reset scope: --all, --tasks, or --messages.'
        })
      }
    })
)
