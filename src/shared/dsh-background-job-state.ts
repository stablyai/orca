import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import {
  isSettledBackgroundTaskState,
  normalizeBackgroundTaskKind
} from './native-chat/input/task-lists/native-chat-background-task-row'
import type { NativeChatBackgroundTaskBlock } from './native-chat/native-chat-types'
import { sliceTailAtCodeUnitLimit } from './text/surrogate-safe-text-slice'

export const DSH_JOB_REGISTERED_METHOD = 'dsh/job_registered'
export const DSH_JOB_SETTLED_METHOD = 'dsh/job_settled'

const DSH_REPORT_MAX_CHARS = 500
const SHELL_TOOL_NAMES = new Set(['bash', 'pwsh'])
const RUNNING_STATUSES = new Set(['running', 'stopping', 'pending', 'started'])
const STOPPED_STATUSES = new Set(['killed', 'stopped', 'cancelled', 'canceled'])
const FAILED_STATUSES = new Set(['failed', 'error', 'timeout', 'timed_out'])
const COMPLETED_STATUSES = new Set(['completed', 'done', 'succeeded', 'success', 'exited'])

const EXIT_CODE_PATTERN = /\bexit[_ ]code:\s*(-?\d+)\b/i
const SIGNAL_PATTERN = /\bsignal:\s*\S+/i
const SANDBOX_FAILURE_PATTERN = /\[sandbox:[^\]]*(?:runner itself failed|denied)/i
const SPILL_PATH_PATTERN =
  /\[(?:some output was dropped from memory|output truncated);\s*full output:\s*([^\]]+)\]/i
const OUTPUT_FILE_LINE_PATTERN = /^\s*output[_ ]file:\s*(.+)$/im

const optionalTimestamp = lazyZodSchema(() =>
  z.number().finite().nonnegative().optional().catch(undefined)
)

const optionalExitCode = lazyZodSchema(() => z.number().int().safe().nullish().catch(undefined))

export const structuredDshJobSchema = lazyZodSchema(() =>
  z.looseObject({
    id: z.string().trim().min(1).optional(),
    jobId: z.string().trim().min(1).optional(),
    job_id: z.string().trim().min(1).optional(),
    kind: z.string().optional(),
    label: z.string().optional(),
    description: z.string().optional(),
    status: z.string().optional(),
    detail: z.string().optional(),
    progress: z.string().optional(),
    summary: z.string().optional(),
    error: z.string().optional(),
    output: z.unknown().optional(),
    text: z.string().optional(),
    exitCode: optionalExitCode,
    exit_code: optionalExitCode,
    startedAt: optionalTimestamp,
    finishedAt: optionalTimestamp,
    outputFile: z.string().optional(),
    output_file: z.string().optional(),
    spillPath: z.string().optional(),
    spillPaths: z.array(z.string()).optional(),
    toolCallId: z.string().trim().min(1).optional()
  })
)

export const structuredDshOutputWrapperSchema = lazyZodSchema(() =>
  z.looseObject({
    text: z.string().optional(),
    output: z.string().optional(),
    outcome: z.string().optional(),
    job: structuredDshJobSchema.optional(),
    jobs: z.array(structuredDshJobSchema).optional()
  })
)

export type DshParsedJobUpdate = {
  taskId: string
  state: NativeChatBackgroundTaskBlock['state']
  kind?: NativeChatBackgroundTaskBlock['kind']
  fallbackKind?: NativeChatBackgroundTaskBlock['kind']
  label?: string
  fallbackLabel?: string
  summary?: string
  error?: string
  outputFile?: string
  startedAt?: number
  settledAt?: number
  knownOnly?: true
}

function boundReportText(text: string | undefined): string | undefined {
  const trimmed = text?.trim()
  if (!trimmed) {
    return undefined
  }
  if (trimmed.length <= DSH_REPORT_MAX_CHARS) {
    return trimmed
  }
  return `\u2026${sliceTailAtCodeUnitLimit(trimmed, DSH_REPORT_MAX_CHARS - 1)}`
}

export function parseJsonObjectIfText(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value
  }
  const trimmed = value.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return value
  }
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

function firstUsablePath(paths: readonly (string | undefined)[]): string | undefined {
  for (const candidate of paths) {
    const trimmed = candidate?.trim()
    if (trimmed && trimmed !== '(unavailable)') {
      return trimmed
    }
  }
  return undefined
}

export function extractDshOutputFile(text: string | undefined): string | undefined {
  if (!text) {
    return undefined
  }
  const spillMatch = SPILL_PATH_PATTERN.exec(text)
  if (spillMatch?.[1]) {
    const chosen = firstUsablePath(spillMatch[1].split(','))
    if (chosen) {
      return chosen
    }
  }
  const lineMatch = OUTPUT_FILE_LINE_PATTERN.exec(text)
  return lineMatch?.[1] ? firstUsablePath([lineMatch[1]]) : undefined
}

export function structuredDshOutputFile(
  record: z.infer<typeof structuredDshJobSchema>,
  fallbackText?: string
): string | undefined {
  const nestedSpills =
    typeof record.output === 'object' &&
    record.output !== null &&
    'spillPaths' in record.output &&
    Array.isArray(record.output.spillPaths)
      ? record.output.spillPaths.filter((entry): entry is string => typeof entry === 'string')
      : []
  return (
    firstUsablePath([
      record.outputFile,
      record.output_file,
      record.spillPath,
      ...(record.spillPaths ?? []),
      ...nestedSpills
    ]) ?? extractDshOutputFile(fallbackText)
  )
}

export function isDshShellToolName(name: string | undefined): boolean {
  return name !== undefined && SHELL_TOOL_NAMES.has(name.trim().toLowerCase())
}

export function mapDshJobKind(kind: string | undefined): NativeChatBackgroundTaskBlock['kind'] {
  const lower = kind?.trim().toLowerCase()
  if (!lower) {
    return 'unknown'
  }
  if (
    lower === 'bash' ||
    lower === 'pwsh' ||
    lower === 'shell' ||
    lower === 'sh' ||
    lower === 'command'
  ) {
    return 'command'
  }
  if (lower === 'subagent') {
    return 'agent'
  }
  return normalizeBackgroundTaskKind(lower)
}

function parseDshExitCode(detail: string | undefined): number | undefined {
  if (!detail) {
    return undefined
  }
  const match = EXIT_CODE_PATTERN.exec(detail)
  if (!match?.[1]) {
    return undefined
  }
  const code = Number.parseInt(match[1], 10)
  return Number.isSafeInteger(code) ? code : undefined
}

export function mapDshJobState(
  status: string | undefined,
  detail?: string,
  exitCode?: number | null,
  options?: { requireExitEvidenceForCompleted?: boolean }
): NativeChatBackgroundTaskBlock['state'] | undefined {
  const lower = status?.trim().toLowerCase()
  const resolvedExit =
    typeof exitCode === 'number' && Number.isSafeInteger(exitCode)
      ? exitCode
      : parseDshExitCode(detail)
  if (lower && RUNNING_STATUSES.has(lower)) {
    return 'working'
  }
  if (lower && STOPPED_STATUSES.has(lower)) {
    return 'idle'
  }
  if (lower && FAILED_STATUSES.has(lower)) {
    return 'blocked'
  }
  if (lower && COMPLETED_STATUSES.has(lower)) {
    if (resolvedExit !== undefined && resolvedExit !== 0) {
      return 'blocked'
    }
    if (detail && (SIGNAL_PATTERN.test(detail) || SANDBOX_FAILURE_PATTERN.test(detail))) {
      return 'blocked'
    }
    if (options?.requireExitEvidenceForCompleted && resolvedExit === undefined) {
      return 'unverifiable'
    }
    return 'done'
  }
  if (!lower && resolvedExit !== undefined) {
    return resolvedExit === 0 ? 'done' : 'blocked'
  }
  return undefined
}

export function formatDshJobReport(input: {
  state: NativeChatBackgroundTaskBlock['state']
  output?: string
  detail?: string
  summary?: string
  error?: string
  exitCode?: number | null
}): Pick<DshParsedJobUpdate, 'summary' | 'error'> {
  const detail = input.detail?.trim()
  const output = boundReportText(input.output)
  const explicitSummary = boundReportText(input.summary)
  const explicitError = boundReportText(input.error)
  if (!isSettledBackgroundTaskState(input.state)) {
    const live = explicitSummary ?? output ?? detail
    return live ? { summary: live } : {}
  }
  if (input.state === 'blocked') {
    const reason =
      detail ?? (typeof input.exitCode === 'number' ? `exit code: ${input.exitCode}` : undefined)
    const body = explicitError ?? output
    const combined =
      reason && body && !body.includes(reason)
        ? boundReportText(`${reason}\n${body}`)
        : (body ?? reason ?? '')
    return { summary: '', error: combined ?? '' }
  }
  if (input.state === 'idle') {
    return { summary: explicitSummary ?? detail ?? '', error: '' }
  }
  return { summary: explicitSummary ?? output ?? detail ?? '', error: '' }
}

export function cleanDshJobOutputBody(rawBody: string): string {
  const trimmed = rawBody.trim()
  return trimmed === '(no new output)' ? '' : trimmed
}

export function parseDshStructuredJob(
  record: z.infer<typeof structuredDshJobSchema>,
  options: {
    fallbackTaskId?: string
    outputOverride?: string
    at?: number
    knownOnly?: true
    requireExitEvidenceForCompleted?: boolean
  } = {}
): DshParsedJobUpdate | null {
  const taskId = record.id ?? record.jobId ?? record.job_id ?? options.fallbackTaskId
  if (!taskId) {
    return null
  }
  const detail = record.progress ?? record.detail
  const exitCode = record.exitCode ?? record.exit_code
  const state = mapDshJobState(record.status, detail, exitCode, {
    requireExitEvidenceForCompleted: options.requireExitEvidenceForCompleted
  })
  if (!state) {
    return null
  }
  const rawTextOutput =
    options.outputOverride ??
    record.text ??
    (typeof record.output === 'string' ? record.output : undefined)
  const cleanedOutput =
    rawTextOutput === undefined ? undefined : cleanDshJobOutputBody(rawTextOutput)
  const outputFile = structuredDshOutputFile(record, rawTextOutput)
  const settled = isSettledBackgroundTaskState(state)
  const description = record.description?.trim()
  const label = record.label?.trim()
  const kind = record.kind ? mapDshJobKind(record.kind) : undefined
  const report = formatDshJobReport({
    state,
    output: cleanedOutput,
    detail,
    summary: record.summary,
    error: record.error,
    exitCode
  })
  return {
    taskId,
    state,
    ...(kind ? { kind } : { fallbackKind: 'command' }),
    ...(description ? { label: description } : label ? { fallbackLabel: label } : {}),
    ...(outputFile ? { outputFile } : {}),
    ...(record.startedAt !== undefined
      ? { startedAt: record.startedAt }
      : !settled && options.at !== undefined
        ? { startedAt: options.at }
        : {}),
    ...(settled && (record.finishedAt !== undefined || options.at !== undefined)
      ? { settledAt: record.finishedAt ?? options.at }
      : {}),
    ...(options.knownOnly ? { knownOnly: true } : {}),
    ...report
  }
}
