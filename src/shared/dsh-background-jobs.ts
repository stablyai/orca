import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import { isSettledBackgroundTaskState } from './native-chat/input/task-lists/native-chat-background-task-row'
import {
  cleanDshJobOutputBody,
  DSH_JOB_SETTLED_METHOD,
  extractDshOutputFile,
  formatDshJobReport,
  isDshShellToolName,
  mapDshJobKind,
  mapDshJobState,
  parseDshStructuredJob,
  parseJsonObjectIfText,
  structuredDshJobSchema,
  structuredDshOutputFile,
  structuredDshOutputWrapperSchema,
  type DshParsedJobUpdate
} from './dsh-background-job-state'

const DSH_JOB_REGISTERED_METHOD = 'dsh/job_registered'
const DSH_JOB_UPDATED_METHOD = 'dsh/job_updated'

const STARTED_JOB_PATTERN = /^\s*started background job\s+(\S+)/im
const STATUS_LINE_PATTERN = /(?:^|\n)\[status:\s*([a-z_-]+)(?:,\s*([^\]]+))?\]\s*$/i
const JOB_LIST_LINE_PATTERN = /^(\S+)\s+\[([^\]]+)\]\s+([a-z_-]+)\s+(?:—|–|--|-)\s+(.+)$/i
const KILL_REQUESTED_PATTERN = /^\s*requested cancellation of job\s+(\S+)/im
const KILL_ALREADY_FINISHED_PATTERN =
  /^\s*job\s+(\S+)\s+had already finished\s+\[status:\s*([a-z_-]+)(?:,\s*([^\]]+))?\]/im
const KILL_GENERIC_CONFIRM_PATTERN = /^\s*(?:killed|stopped|cancelled|canceled)\b/i
const COMPLETION_NOTICE_PATTERN =
  /^\s*background job\s+(\S+)\s+\(([^:)]+):\s*([\s\S]*?)\)\s+finished\s+\[status:\s*([a-z_-]+)(?:,\s*([^\]]+))?\](?:\.\s*(?:(No new output\.|Read its output with job_output\.)|Output:\n([\s\S]*))|\s*\n\[notice truncated\]\nDone;\s*job_output\.)?\s*$/i
const TASK_NOTIFICATION_TAG_PATTERN = /<task-notification>([\s\S]*?)<\/task-notification>/i

const shellInputSchema = lazyZodSchema(() =>
  z.looseObject({
    command: z.string().optional(),
    description: z.string().optional(),
    run_in_background: z.boolean().optional(),
    runInBackground: z.boolean().optional()
  })
)

const jobIdInputSchema = lazyZodSchema(() =>
  z.looseObject({
    job_id: z.string().trim().min(1).optional(),
    jobId: z.string().trim().min(1).optional(),
    reason: z.string().optional()
  })
)

function trimJobToken(token: string): string {
  return token.replace(/[.,;)\]]+$/, '').trim()
}

export function parseDshShellBackgroundStart(
  toolName: string | undefined,
  rawInput: unknown,
  outputText: string | undefined,
  rawOutput: unknown,
  at?: number
): DshParsedJobUpdate | null {
  if (!isDshShellToolName(toolName)) {
    return null
  }
  const parsedInput = shellInputSchema.safeParse(parseJsonObjectIfText(rawInput)).data
  const explicitBackground =
    parsedInput?.run_in_background === true || parsedInput?.runInBackground === true
  const providerStructured =
    typeof rawOutput === 'object' && rawOutput !== null
      ? structuredDshJobSchema.safeParse(rawOutput).data
      : undefined
  const explicitCandidate =
    providerStructured ??
    (explicitBackground
      ? (() => {
          const parsedText = parseJsonObjectIfText(outputText)
          return typeof parsedText === 'object' && parsedText !== null
            ? structuredDshJobSchema.safeParse(parsedText).data
            : undefined
        })()
      : undefined)

  let taskId: string | undefined
  if (explicitBackground) {
    taskId = explicitCandidate?.jobId ?? explicitCandidate?.job_id ?? explicitCandidate?.id
    if (!taskId && outputText) {
      const match = STARTED_JOB_PATTERN.exec(outputText)
      taskId = match?.[1] ? trimJobToken(match[1]) : undefined
    }
  } else if (
    providerStructured?.kind === 'promoted' &&
    (providerStructured.jobId ?? providerStructured.job_id)
  ) {
    // Only trust provider-origin rawOutput metadata for foreground promotions; never infer from command stdout.
    taskId = providerStructured.jobId ?? providerStructured.job_id
  }

  if (!taskId) {
    return null
  }
  const description = parsedInput?.description?.trim()
  const command = parsedInput?.command?.trim()
  const outputFile = explicitCandidate
    ? structuredDshOutputFile(explicitCandidate, outputText)
    : extractDshOutputFile(outputText)
  return {
    taskId,
    state: 'working',
    kind: 'command',
    ...(description ? { label: description } : command ? { fallbackLabel: command } : {}),
    ...(outputFile ? { outputFile } : {}),
    ...(at === undefined ? {} : { startedAt: at })
  }
}

export function parseDshJobOutputResult(
  rawInput: unknown,
  outputText: string | undefined,
  rawOutput: unknown,
  at?: number
): DshParsedJobUpdate | null {
  const input = jobIdInputSchema.safeParse(parseJsonObjectIfText(rawInput)).data
  const inputJobId = input?.job_id ?? input?.jobId
  const structuredCandidate =
    typeof rawOutput === 'object' && rawOutput !== null
      ? rawOutput
      : parseJsonObjectIfText(outputText)
  if (typeof structuredCandidate === 'object' && structuredCandidate !== null) {
    const wrapped = structuredDshOutputWrapperSchema.safeParse(structuredCandidate).data
    if (wrapped?.job) {
      const parsed = parseDshStructuredJob(wrapped.job, {
        fallbackTaskId: inputJobId,
        outputOverride: wrapped.text ?? wrapped.output,
        at
      })
      if (parsed) {
        return parsed
      }
    }
    const flat = structuredDshJobSchema.safeParse(structuredCandidate).data
    if (flat) {
      const parsed = parseDshStructuredJob(flat, { fallbackTaskId: inputJobId, at })
      if (parsed) {
        return parsed
      }
    }
  }
  if (!inputJobId || !outputText) {
    return null
  }
  const statusMatch = STATUS_LINE_PATTERN.exec(outputText)
  if (!statusMatch?.[1]) {
    return null
  }
  const status = statusMatch[1]
  const detail = statusMatch[2]?.trim()
  const state = mapDshJobState(status, detail)
  if (!state) {
    return null
  }
  const bodyRaw = outputText.slice(0, statusMatch.index)
  const outputFile = extractDshOutputFile(bodyRaw)
  const cleanedBody = cleanDshJobOutputBody(bodyRaw)
  const settled = isSettledBackgroundTaskState(state)
  return {
    taskId: inputJobId,
    state,
    fallbackKind: 'command',
    ...(outputFile ? { outputFile } : {}),
    ...(settled && at !== undefined ? { settledAt: at } : {}),
    ...formatDshJobReport({ state, output: cleanedBody, detail })
  }
}

export function parseDshJobListResult(
  outputText: string | undefined,
  rawOutput: unknown,
  at?: number
): DshParsedJobUpdate[] {
  const structuredCandidate =
    rawOutput !== undefined ? rawOutput : parseJsonObjectIfText(outputText)
  if (Array.isArray(structuredCandidate)) {
    return structuredCandidate.flatMap((entry) => {
      const parsed = structuredDshJobSchema.safeParse(entry).data
      const update = parsed
        ? parseDshStructuredJob(parsed, { at, requireExitEvidenceForCompleted: true })
        : null
      return update ? [update] : []
    })
  }
  if (typeof structuredCandidate === 'object' && structuredCandidate !== null) {
    const wrapped = structuredDshOutputWrapperSchema.safeParse(structuredCandidate).data
    if (wrapped?.jobs) {
      return wrapped.jobs.flatMap((entry) => {
        const update = parseDshStructuredJob(entry, { at, requireExitEvidenceForCompleted: true })
        return update ? [update] : []
      })
    }
  }
  if (!outputText) {
    return []
  }
  const trimmed = outputText.trim()
  if (!trimmed || trimmed === '(no background jobs)') {
    return []
  }
  const updates: DshParsedJobUpdate[] = []
  for (const line of trimmed.split(/\r?\n/)) {
    const match = JOB_LIST_LINE_PATTERN.exec(line.trim())
    if (!match) {
      continue
    }
    const taskId = match[1]?.trim()
    const kind = mapDshJobKind(match[2])
    const state = mapDshJobState(match[3], undefined, undefined, {
      requireExitEvidenceForCompleted: true
    })
    const label = match[4]?.trim()
    if (!taskId || !state) {
      continue
    }
    const settled = isSettledBackgroundTaskState(state)
    updates.push({
      taskId,
      state,
      kind,
      ...(label ? { fallbackLabel: label } : {}),
      ...(!settled && at !== undefined ? { startedAt: at } : {}),
      ...(settled && at !== undefined ? { settledAt: at } : {})
    })
  }
  return updates
}

export function parseDshJobKillResult(
  rawInput: unknown,
  outputText: string | undefined,
  rawOutput: unknown,
  at?: number
): DshParsedJobUpdate | null {
  const input = jobIdInputSchema.safeParse(parseJsonObjectIfText(rawInput)).data
  const inputJobId = input?.job_id ?? input?.jobId
  const reason = input?.reason?.trim()
  const structuredCandidate =
    typeof rawOutput === 'object' && rawOutput !== null
      ? rawOutput
      : parseJsonObjectIfText(outputText)
  if (typeof structuredCandidate === 'object' && structuredCandidate !== null) {
    const wrapped = structuredDshOutputWrapperSchema.safeParse(structuredCandidate).data
    if (wrapped?.outcome === 'cancellation-requested') {
      const taskId = wrapped.job?.id ?? wrapped.job?.jobId ?? inputJobId
      return taskId
        ? {
            taskId,
            state: 'working',
            knownOnly: true,
            ...formatDshJobReport({ state: 'working', detail: reason })
          }
        : null
    }
    if (wrapped?.outcome === 'already-finished' && wrapped.job) {
      const parsed = parseDshStructuredJob(wrapped.job, { fallbackTaskId: inputJobId, at })
      if (parsed) {
        return parsed
      }
    }
  }
  if (!outputText) {
    return null
  }
  const requested = KILL_REQUESTED_PATTERN.exec(outputText)
  if (requested?.[1]) {
    return {
      taskId: trimJobToken(requested[1]),
      state: 'working',
      knownOnly: true,
      ...formatDshJobReport({ state: 'working', detail: reason })
    }
  }
  const finished = KILL_ALREADY_FINISHED_PATTERN.exec(outputText)
  if (finished?.[1]) {
    const state = mapDshJobState(finished[2], finished[3]) ?? 'idle'
    return {
      taskId: trimJobToken(finished[1]),
      state,
      ...(at === undefined ? {} : { settledAt: at }),
      ...formatDshJobReport({ state, detail: finished[3] })
    }
  }
  if (inputJobId && KILL_GENERIC_CONFIRM_PATTERN.test(outputText)) {
    return {
      taskId: inputJobId,
      state: 'idle',
      ...(at === undefined ? {} : { settledAt: at }),
      ...formatDshJobReport({ state: 'idle', detail: reason })
    }
  }
  return null
}

function readXmlTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'i').exec(xml)
  return match?.[1]?.trim() || undefined
}

export function parseDshCompletionNoticeText(text: string, at?: number): DshParsedJobUpdate | null {
  const noticeMatch = COMPLETION_NOTICE_PATTERN.exec(text)
  if (noticeMatch?.[1] && noticeMatch[4]) {
    const taskId = trimJobToken(noticeMatch[1])
    const kind = mapDshJobKind(noticeMatch[2])
    const label = noticeMatch[3]?.trim()
    const detail = noticeMatch[5]?.trim()
    const state = mapDshJobState(noticeMatch[4], detail)
    if (!taskId || !state) {
      return null
    }
    const inlineOutput = noticeMatch[7]
    const outputFile = extractDshOutputFile(inlineOutput)
    return {
      taskId,
      state,
      kind,
      ...(label ? { fallbackLabel: label } : {}),
      ...(outputFile ? { outputFile } : {}),
      ...(at === undefined ? {} : { settledAt: at }),
      ...formatDshJobReport({ state, output: inlineOutput, detail })
    }
  }
  const xmlMatch = TASK_NOTIFICATION_TAG_PATTERN.exec(text)
  if (!xmlMatch?.[1]) {
    return null
  }
  const inner = xmlMatch[1]
  const taskId = readXmlTag(inner, 'task-id') ?? readXmlTag(inner, 'job-id')
  const rawStatus = readXmlTag(inner, 'status')
  const rawExit = readXmlTag(inner, 'exit-code')
  const exitCode = rawExit !== undefined ? Number.parseInt(rawExit, 10) : undefined
  const summary = readXmlTag(inner, 'summary')
  const result = readXmlTag(inner, 'result') ?? readXmlTag(inner, 'output')
  const error = readXmlTag(inner, 'error')
  const outputFile = readXmlTag(inner, 'output-file')
  const label = readXmlTag(inner, 'description') ?? readXmlTag(inner, 'label')
  const state = mapDshJobState(
    rawStatus,
    summary ?? error,
    Number.isSafeInteger(exitCode) ? exitCode : undefined
  )
  if (!taskId || !state) {
    return null
  }
  return {
    taskId,
    state,
    fallbackKind: 'command',
    ...(label ? { fallbackLabel: label } : {}),
    ...(outputFile ? { outputFile } : {}),
    ...(isSettledBackgroundTaskState(state) && at !== undefined ? { settledAt: at } : {}),
    ...formatDshJobReport({ state, output: result, summary, error, exitCode })
  }
}

export function parseDshJobNotificationPayload(
  canonicalMethod: string,
  params: unknown,
  at?: number
): DshParsedJobUpdate | null {
  if (
    canonicalMethod !== DSH_JOB_REGISTERED_METHOD &&
    canonicalMethod !== DSH_JOB_UPDATED_METHOD &&
    canonicalMethod !== DSH_JOB_SETTLED_METHOD
  ) {
    return null
  }
  const parsed = structuredDshJobSchema.safeParse(params).data
  if (!parsed) {
    return null
  }
  const withDefaultStatus =
    canonicalMethod === DSH_JOB_REGISTERED_METHOD && !parsed.status
      ? { ...parsed, status: 'running' }
      : parsed
  const knownOnly =
    typeof params === 'object' &&
    params !== null &&
    'knownOnly' in params &&
    params.knownOnly === true
      ? true
      : undefined
  return parseDshStructuredJob(withDefaultStatus, { at, knownOnly })
}
