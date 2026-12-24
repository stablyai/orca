import { isRecord } from '../../agent-status/child-work/agent-status-child-work-value-guards'

export const BROWSER_EVAL_ORIGIN_METHOD = 'browser.evalAtOrigin'
export const BROWSER_EVAL_ORIGIN_PATH = ['browser', 'eval-origin'] as const

export function isBrowserOriginEvalCommand(path: readonly string[]): boolean {
  const [browser, evalOrigin] = BROWSER_EVAL_ORIGIN_PATH
  return path[0] === evalOrigin || (path[0] === browser && path[1] === evalOrigin)
}

export type BrowserEvalAtOriginParams = {
  expectOrigin: string
  expectProfileId: string
  expression: string
}

export type BrowserEvalAtOriginResult = {
  result: string
  browserPageId: string
  profileId: string
}

export function isExactHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && (value === url.origin || value === `${url.origin}/`)
  } catch {
    return false
  }
}

export function isBrowserEvalOriginId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
}

const publicErrors = new Map([
  [
    'invalid_argument',
    'Pass --expect-origin with a canonical HTTPS origin, --expect-profile with a profile ID, and --expression.'
  ],
  ['browser_eval_guard_unsupported', 'Origin eval requires a supported local Orca browser.'],
  [
    'browser_eval_page_not_found',
    'Open a local tab at the expected origin in the requested profile.'
  ],
  [
    'browser_eval_page_ambiguous',
    'Leave one local tab at the expected origin in the requested profile.'
  ],
  [
    'browser_expected_profile_mismatch',
    'The tab profile changed. Confirm the intended profile before another request.'
  ],
  [
    'browser_expected_url_mismatch',
    'The tab URL changed. Confirm the intended page before another request.'
  ],
  [
    'browser_eval_document_changed',
    'The tab or main document changed. Confirm the intended page before another request.'
  ],
  ['browser_dialog_open', 'Answer the browser dialog before another request.'],
  ['browser_dialog_opened', 'A browser dialog interrupted evaluation.'],
  ['runtime_timeout', 'The Orca runtime timed out.'],
  ['runtime_unavailable', 'The local Orca runtime is unavailable.'],
  ['forbidden', 'The local Orca runtime refused origin eval for this caller.']
])

export function originEvalOutcome(data: unknown): boolean | undefined {
  return isRecord(data) && typeof data.mayHaveStarted === 'boolean'
    ? data.mayHaveStarted
    : undefined
}

export function originEvalPublicError(code: string | undefined, mayHaveStarted: boolean) {
  const publicCode =
    code === 'method_not_found' || code === 'method_not_supported'
      ? 'browser_eval_guard_unsupported'
      : (code ?? '')
  const message = publicErrors.get(publicCode)
  return {
    code: message === undefined ? 'browser_eval_error' : publicCode,
    message: message ?? 'Origin eval failed before returning a result.',
    data: { mayHaveStarted }
  }
}
