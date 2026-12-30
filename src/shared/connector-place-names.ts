// Places as rules and results named them before refs: ids and keys the cloud matches by name. Where
// the host's Orca Cloud takes refs, the host turns these and any link or #name into refs instead.
import type { CloudEventSource } from './automation-event-triggers'
import { TEAMS_ID } from './connector-bot-teams-contract'
import { LINEAR_ISSUE_KEY_PATTERN } from './connector-bot-linear-contract'

type PlaceSource = CloudEventSource

export const LEGACY_PLACE_WORDS: Record<PlaceSource, string> = {
  slack: 'Slack channel ids (C0123ABCD) or pasted channel links',
  github: 'repos as owner/name',
  linear: 'Linear team keys (ENG)',
  teams: 'refs of Teams channels (teams:<company>:<channel>)'
}

const TEAMS_CHANNEL = `teams:${TEAMS_ID}:19%3A[\\w-]+%40thread\\.(?:tacv2|skype)`

// A name in place of an id would never match, so the rule would silently never start.
const LEGACY_PLACE_PATTERNS: Record<PlaceSource, RegExp> = {
  // An id has a digit or is a full-length upper-case id, so names like general aren't (dev2 still is).
  slack: /^(?:[CGD][A-Z0-9]{8,}|[CGDcgd][A-Za-z]*\d[A-Za-z0-9]*)$/,
  github: /^[\w.-]+\/[\w.-]+$/,
  linear: /^[A-Za-z0-9]{1,16}$/,
  // Every cloud that takes a Teams rule takes refs.
  teams: new RegExp(`^${TEAMS_CHANNEL}$`)
}

// A pasted link: <team>.slack.com/archives/C0123ABCD[/p...] or app.slack.com/client/T0123/C0123ABCD.
const SLACK_CHANNEL_LINK =
  /^https?:\/\/(?:[\w-]+\.)*slack\.com\/(?:archives|client\/[A-Z0-9]+)\/([CGD][A-Z0-9]+)(?:[/?#]|$)/i

/** The channel id a pasted Slack channel or message link names; anything else as written. */
export function slackChannelIdOf(place: string): string {
  return SLACK_CHANNEL_LINK.exec(place)?.[1] ?? place
}

/** A rule's place as written before refs, in its one spelling; null when it isn't one. */
export function legacyPlaceOf(source: PlaceSource, raw: string): string | null {
  const place = source === 'slack' ? slackChannelIdOf(raw.trim()) : raw.trim()
  if (!LEGACY_PLACE_PATTERNS[source].test(place)) {
    return null
  }
  // Slack ids are upper case and GitHub names any case, so one rule has one spelling.
  return source === 'slack'
    ? place.toUpperCase()
    : source === 'github'
      ? place.toLowerCase()
      : place
}

// One thread, issue or pull request, as rules named it before refs.
const LEGACY_SUBJECT_PATTERNS: Record<PlaceSource, RegExp> = {
  slack: /^[A-Z0-9]+:[CGD][A-Z0-9]+:\d+\.\d+$/i,
  github: /^[\w.-]+\/[\w.-]+#\d+$/,
  linear: LINEAR_ISSUE_KEY_PATTERN,
  teams: new RegExp(`^${TEAMS_CHANNEL}:\\d{1,16}$`)
}

export const LEGACY_SUBJECT_WORDS: Record<PlaceSource, string> = {
  slack: 'one thread, as team:channel:ts',
  github: 'one issue or pull request, as owner/name#482',
  linear: 'one issue, as ENG-123',
  teams: 'one thread, as teams:<company>:<channel>:<thread>'
}

/** A rule's subject as written before refs; null when it isn't one. */
export function legacySubjectOf(source: PlaceSource, raw: string): string | null {
  const subject = raw.trim()
  if (!LEGACY_SUBJECT_PATTERNS[source].test(subject)) {
    return null
  }
  return source === 'github' ? subject.toLowerCase() : subject
}

/** A result's channel or Linear issue as written before refs; null when it isn't one. */
export function legacyResultPlaceOf(kind: 'channel' | 'linearIssue', raw: string): string | null {
  if (kind === 'linearIssue') {
    return LINEAR_ISSUE_KEY_PATTERN.test(raw.trim()) ? raw.trim() : null
  }
  return legacyPlaceOf('slack', raw)
}

/** Whether the value is already a ref of the source; past its prefix only the cloud reads it. */
export function isRefOf(source: string, value: string): boolean {
  return value.startsWith(`${source}:`)
}

// A whole workspace as a place (linear:<org>:workspace), which only a cloud listing `places` reads.
const WORKSPACE_REF = /^[a-z]+:[^:\s]+:workspace$/
export const isConnectorWorkspaceRef = (value: string): boolean => WORKSPACE_REF.test(value.trim())
