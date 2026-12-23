// Shared contract and validation for deliver-only bot automations (#70732):
// delivers precheck stdout to a fixed automation destination without starting an agent or exposing tokens.

import type { AutomationBotResultsTo } from '../automation-bot-target'

export const DELIVER_ONLY_DEFAULT_MAX_LENGTH = 4_000
export const DELIVER_ONLY_MAX_LENGTH_CAP = 16_000
export const DELIVER_ONLY_DEFAULT_MAX_PER_HOUR = 10
export const DELIVER_ONLY_MAX_PER_HOUR_CAP = 60
export const DELIVER_ONLY_RATE_WINDOW_MS = 60 * 60 * 1000
export const DELIVER_ONLY_DEDUP_WINDOW_MS = 60 * 60 * 1000

export type AutomationBotDeliverOnly = {
  /** Off by default; must be explicitly enabled by the owner per automation. */
  enabled: boolean
  /** Max delivered text length in characters (default 4000, max 16000). */
  maxLength?: number
  /** Max deliveries allowed per hour for this automation (default 10, max 60). */
  maxPerHour?: number
  /** If delivery fails (e.g. cloud/Slack error), fall back to a normal agent run. */
  fallbackToAgent?: boolean
}

export function isDeliverOnlyFixedDestination(resultsTo: AutomationBotResultsTo): boolean {
  return resultsTo !== 'none' && resultsTo !== 'thread'
}

export function effectiveDeliverOnlyMaxLength(config: AutomationBotDeliverOnly): number {
  const raw = config.maxLength ?? DELIVER_ONLY_DEFAULT_MAX_LENGTH
  return Math.max(1, Math.min(Math.trunc(raw), DELIVER_ONLY_MAX_LENGTH_CAP))
}

export function effectiveDeliverOnlyMaxPerHour(config: AutomationBotDeliverOnly): number {
  const raw = config.maxPerHour ?? DELIVER_ONLY_DEFAULT_MAX_PER_HOUR
  return Math.max(1, Math.min(Math.trunc(raw), DELIVER_ONLY_MAX_PER_HOUR_CAP))
}

/** Validates deliver-only configuration invariants; returns an error message or null when valid. */
export function deliverOnlyValidationError(input: {
  deliverOnly?: AutomationBotDeliverOnly
  resultsTo: AutomationBotResultsTo
  hasPrecheck: boolean
}): string | null {
  const { deliverOnly } = input
  if (!deliverOnly?.enabled) {
    return null
  }
  if (!input.hasPrecheck) {
    return 'Deliver-only mode requires a --precheck command whose stdout provides the message to deliver.'
  }
  if (!isDeliverOnlyFixedDestination(input.resultsTo)) {
    return 'Deliver-only mode requires a fixed destination (--results-to chat, channel:<channel>, linear:<issue>, or owner).'
  }
  if (
    deliverOnly.maxLength !== undefined &&
    (!Number.isInteger(deliverOnly.maxLength) ||
      deliverOnly.maxLength < 1 ||
      deliverOnly.maxLength > DELIVER_ONLY_MAX_LENGTH_CAP)
  ) {
    return `Deliver-only max length must be an integer between 1 and ${DELIVER_ONLY_MAX_LENGTH_CAP}.`
  }
  if (
    deliverOnly.maxPerHour !== undefined &&
    (!Number.isInteger(deliverOnly.maxPerHour) ||
      deliverOnly.maxPerHour < 1 ||
      deliverOnly.maxPerHour > DELIVER_ONLY_MAX_PER_HOUR_CAP)
  ) {
    return `Deliver-only rate limit must be an integer between 1 and ${DELIVER_ONLY_MAX_PER_HOUR_CAP} per hour.`
  }
  return null
}

/** Strips non-printable control characters while preserving newlines and tabs (text-only safety). */
export function sanitizeDeliverOnlyText(raw: string): string {
  // Strip OSC (e.g. hyperlinks) and CSI ANSI escape sequences first, then drop control chars except \t, \n, \r.
  // oxlint-disable-next-line no-control-regex
  const noOsc = raw.replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
  // oxlint-disable-next-line no-control-regex
  const noAnsi = noOsc.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
  // oxlint-disable-next-line no-control-regex
  return noAnsi.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
}
