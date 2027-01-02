import { stat } from 'node:fs/promises'
import type { OrcaVmRecipe } from '../../workspace-setup/orca-yaml-hook-types'
import { errorMessage } from '../../errors/error-message'
import { assertJsonTextStructureWithinLimits } from '../../json-stream/json-text-structure-limit'
import { stripAnsiEscapeSequences } from '../../terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '../../text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { isPlainRecord } from '../../validation/plain-record'
import {
  ephemeralVmExitFailure,
  ephemeralVmFailure,
  type EphemeralVmFailure
} from './ephemeral-vm-failure-copy'
import { redactEphemeralVmRecipeDiagnosticText } from './ephemeral-vm-recipe-diagnostic-redaction'
import { buildEphemeralVmRecipeLifecyclePayload } from './ephemeral-vm-recipe-lifecycle-payload'
import type { ProcessRunResult } from './ephemeral-vm-recipe-process'
import type {
  EphemeralVmRecipeCleanupResult,
  EphemeralVmRecipeLifecycleArgs
} from './ephemeral-vm-recipe-runner'
import { runRecipeStep } from './ephemeral-vm-recipe-step'
import {
  DEFAULT_EPHEMERAL_VM_BEFORE_SUSPEND_TIMEOUT_SECONDS,
  formatEphemeralVmRecipeTimeout,
  getEphemeralVmRecipeTimeoutSeconds
} from './ephemeral-vm-recipe-timeouts'

const MAX_BEFORE_SUSPEND_REASON_CHARS = 240
const BEFORE_SUSPEND_JSON_STRUCTURE_LIMITS = {
  structuralTokens: 64 * 1024,
  nestingDepth: 32
} as const

type EphemeralVmRecipeBeforeSuspendResult = EphemeralVmRecipeCleanupResult

function sanitizeBeforeSuspendReason(raw: string): string {
  const safe = toSafeDisplayLine(
    stripAnsiEscapeSequences(redactEphemeralVmRecipeDiagnosticText(raw))
  )
  if (safe.length <= MAX_BEFORE_SUSPEND_REASON_CHARS) {
    return safe
  }
  return `${sliceAtCodeUnitLimit(safe, MAX_BEFORE_SUSPEND_REASON_CHARS - 1).trimEnd()}…`
}

type StructuredBeforeSuspendReply = {
  allow?: boolean
  reason?: string
}

type ParsedBeforeSuspendReply =
  | { kind: 'none' }
  | { kind: 'reply'; reply: StructuredBeforeSuspendReply }
  | { kind: 'invalid'; reason: string }

function parseStructuredBeforeSuspendReply(stdout: string): ParsedBeforeSuspendReply {
  const trimmed = stdout.trim()
  if (!trimmed.startsWith('{')) {
    return { kind: 'none' }
  }
  try {
    assertJsonTextStructureWithinLimits(trimmed, BEFORE_SUSPEND_JSON_STRUCTURE_LIMITS)
  } catch {
    return {
      kind: 'invalid',
      reason: 'Structured beforeSuspend output exceeded JSON structure limits.'
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { kind: 'invalid', reason: 'Malformed structured beforeSuspend JSON output.' }
  }
  if (!isPlainRecord(parsed)) {
    return { kind: 'invalid', reason: 'Malformed structured beforeSuspend JSON output.' }
  }
  if (
    ('allow' in parsed && typeof parsed.allow !== 'boolean') ||
    ('ok' in parsed && typeof parsed.ok !== 'boolean')
  ) {
    return {
      kind: 'invalid',
      reason: 'Structured beforeSuspend output must use a boolean allow field.'
    }
  }
  const allow =
    typeof parsed.allow === 'boolean'
      ? parsed.allow
      : typeof parsed.ok === 'boolean'
        ? parsed.ok
        : undefined
  const reason =
    typeof parsed.reason === 'string' && parsed.reason.trim()
      ? parsed.reason
      : typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message
        : typeof parsed.error === 'string' && parsed.error.trim()
          ? parsed.error
          : undefined
  return {
    kind: 'reply',
    reply: {
      ...(allow !== undefined ? { allow } : {}),
      ...(reason !== undefined ? { reason } : {})
    }
  }
}

function evaluateBeforeSuspendFailure(
  recipe: Pick<OrcaVmRecipe, 'timeoutSeconds'>,
  result: ProcessRunResult
): EphemeralVmFailure | null {
  if (result.timedOut) {
    const timeoutSeconds =
      getEphemeralVmRecipeTimeoutSeconds(recipe, 'beforeSuspend') ??
      DEFAULT_EPHEMERAL_VM_BEFORE_SUSPEND_TIMEOUT_SECONDS
    return ephemeralVmFailure('beforeSuspendTimedOut', {
      timeout: formatEphemeralVmRecipeTimeout(timeoutSeconds),
      timeoutSeconds
    })
  }
  if (result.aborted) {
    return ephemeralVmFailure('beforeSuspendCancelled')
  }
  const structured: ParsedBeforeSuspendReply = result.stdoutTruncated
    ? {
        kind: 'invalid',
        reason: 'beforeSuspend output exceeded the capture limit and was truncated.'
      }
    : parseStructuredBeforeSuspendReply(result.stdout)
  if (result.exitCode === 0) {
    if (structured.kind === 'invalid') {
      return ephemeralVmFailure('beforeSuspendRefused', { reason: structured.reason })
    }
    if (structured.kind !== 'reply' || structured.reply.allow !== false) {
      return null
    }
    const reason = sanitizeBeforeSuspendReason(structured.reply.reason ?? '')
    return reason
      ? ephemeralVmFailure('beforeSuspendRefused', { reason })
      : ephemeralVmFailure('beforeSuspendRefused', {
          reason: 'Active work reported by recipe preflight.'
        })
  }
  const structuredReason = structured.kind === 'reply' ? structured.reply.reason : undefined
  const rawReason = structuredReason ?? (result.stderr.trim() || result.stdout.trim())
  const reason = sanitizeBeforeSuspendReason(rawReason)
  if (reason) {
    return ephemeralVmFailure('beforeSuspendRefused', { reason })
  }
  return ephemeralVmExitFailure('beforeSuspend', result.exitCode)
}

export async function runEphemeralVmRecipeBeforeSuspend(
  args: EphemeralVmRecipeLifecycleArgs
): Promise<EphemeralVmRecipeBeforeSuspendResult> {
  if (!args.recipe.beforeSuspend) {
    return { ok: true, skipped: true, stdout: '', stderr: '', exitCode: null, signal: null }
  }
  try {
    const info = await stat(args.repoPath)
    if (!info.isDirectory()) {
      throw new Error(`Recipe repo path is not a directory: ${args.repoPath}`)
    }
  } catch (error) {
    const reason = sanitizeBeforeSuspendReason(errorMessage(error)) || 'Invalid recipe repo path.'
    return {
      ok: false,
      skipped: false,
      ...ephemeralVmFailure('beforeSuspendSpawnFailed', { reason }),
      stdout: '',
      stderr: '',
      exitCode: null,
      signal: null
    }
  }

  const payload = buildEphemeralVmRecipeLifecyclePayload({ ...args, mode: 'beforeSuspend' })
  let processResult: ProcessRunResult
  try {
    processResult = await runRecipeStep(
      args,
      'beforeSuspend',
      args.recipe.beforeSuspend,
      args.context,
      `${JSON.stringify(payload)}\n`
    )
  } catch (error) {
    const reason = sanitizeBeforeSuspendReason(errorMessage(error)) || 'Failed to launch script.'
    return {
      ok: false,
      skipped: false,
      ...ephemeralVmFailure('beforeSuspendSpawnFailed', { reason }),
      stdout: '',
      stderr: '',
      exitCode: null,
      signal: null
    }
  }

  const failure = evaluateBeforeSuspendFailure(args.recipe, processResult)
  if (failure) {
    return { ok: false, skipped: false, ...failure, ...processResult }
  }

  return { ok: true, skipped: false, ...processResult }
}
