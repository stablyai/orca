// Pull request CI and conflict state a wait's caller already has, declared with `watch-pr --heard`.
// Orca Cloud tells a newly made wait the pull request's current state under the key it was first
// sent with, so a watch made again from the run that state woke would wake on it again. The run's
// prompt prints the token; a wait made with it starts nothing on an event that matches an entry.
import type { Automation } from './automations/automation-definition'
import type { AutomationRunEvent } from './automation-event-triggers'
import { PR_STATE_EVENT_KINDS } from './automation-github-triggers'

const HEARD_KINDS: readonly string[] = [...PR_STATE_EVENT_KINDS, 'ci_failed']
/** The newest entries a token keeps: a pull request's current CI and conflict state, with room. */
export const MAX_HEARD = 8
// kind, pull request, key, and ci_finished's result (only it has one); each a printable word
// without quote or backslash, so JSON never escapes it and MAX_HEARD of the longest fit MAX_TOKEN.
const WORD = '[!#-\\[\\]-~]'
const OTHER_KINDS = HEARD_KINDS.filter((kind) => kind !== 'ci_finished')
const HEARD_ENTRY = new RegExp(
  `^(?:ci_finished ${WORD}{1,200} ${WORD}{1,300} [a-z]{1,16}|(?:${OTHER_KINDS.join('|')}) ${WORD}{1,200} ${WORD}{1,300} )$`
)
const MAX_TOKEN = 8000

export const HEARD_TOKEN_ERROR = '--heard takes the token a watch-pr run printed'

type PrStateEvent = Pick<AutomationRunEvent, 'source' | 'event' | 'key' | 'subject' | 'text'>

export function isPrStateEvent(event: Pick<AutomationRunEvent, 'source' | 'event'>): boolean {
  return event.source === 'github' && HEARD_KINDS.includes(event.event)
}

/** What the event told: its kind, pull request and key, and for ci_finished the result its text
 *  ends with, so a key reused for another result never matches. Null when it can't be told apart
 *  from other state: a ci_finished without its result, or a word an entry can't hold. */
function heardOf(event: PrStateEvent): string | null {
  const result =
    event.event === 'ci_finished' ? (/\[result=(\w+)\]\s*$/.exec(event.text ?? '')?.[1] ?? '') : ''
  const entry = [event.event, event.subject?.toLowerCase() ?? '', event.key, result.toLowerCase()]
  return isPrStateEvent(event) && isHeardEntry(entry.join(' ')) ? entry.join(' ') : null
}

/** An entry without its result: the kind, pull request and key it is about. */
function stateOf(entry: string): string {
  return entry.slice(0, entry.lastIndexOf(' '))
}

export function isHeardEntry(entry: string): boolean {
  return HEARD_ENTRY.test(entry)
}

/** The event is pull request state the wait was made knowing. */
export function alreadyHeard(automation: Pick<Automation, 'once'>, event: PrStateEvent): boolean {
  const told = heardOf(event)
  return told !== null && (automation.once?.heard?.includes(told) ?? false)
}

/** What a watch made again from this run already has: what its wait was made knowing, and the
 *  run's event when it is CI or conflict state, in place of an older result for its key; the newest
 *  MAX_HEARD. */
export function heardAfterRun(
  automation: Pick<Automation, 'once'>,
  event: PrStateEvent | undefined
): string[] {
  const known = automation.once?.heard ?? []
  const told = event ? heardOf(event) : null
  // Only a key's newest result is known: CI that returns to an earlier result is news.
  const entries = told ? [...known.filter((e) => stateOf(e) !== stateOf(told)), told] : known
  return entries.slice(-MAX_HEARD)
}

function toBase64Url(text: string): string {
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function encodeHeardToken(entries: readonly string[]): string {
  return toBase64Url(JSON.stringify(entries))
}

/** The entries a token declares; null when it isn't one a run printed. */
export function parseHeardToken(token: string): string[] | null {
  if (token.length > MAX_TOKEN || !/^[A-Za-z0-9_-]+$/.test(token)) {
    return null
  }
  let entries: unknown
  try {
    entries = JSON.parse(atob(token.replaceAll('-', '+').replaceAll('_', '/')))
  } catch {
    return null
  }
  return Array.isArray(entries) &&
    entries.length > 0 &&
    entries.length <= MAX_HEARD &&
    entries.every((entry) => typeof entry === 'string' && isHeardEntry(entry))
    ? entries
    : null
}
