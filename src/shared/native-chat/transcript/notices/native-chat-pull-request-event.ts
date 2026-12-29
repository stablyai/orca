import {
  noteRevisedInPlace,
  revisedInPlace
} from '../../../agent-session/view/revised-in-place-lists'
import { parseAgentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import type {
  NativeChatMessage,
  NativeChatTextBlock,
  PullRequestEventGroupEntry
} from '../../native-chat-types'

/** A host status line about a finished CI result on a pull request a chat opened or pushed to. */
export const PULL_REQUEST_EVENT_PRESENTATION = 'pull-request-event'

export type PullRequestEventVerdict = 'failure' | 'success'

export type PullRequestEventIdentity = {
  forgeHost: string
  owner: string
  repo: string
  number: number
  headSha: string
  occurrence: number
}

const ID_PREFIX = 'pr-event:'
const ID_PATTERN = /^pr-event:([^/]+)\/([^/]+)\/([^/#]+)#(\d+):([0-9a-f]{7,64}):(\d+)$/u

export function pullRequestKey(pr: {
  forgeHost: string
  owner: string
  repo: string
  number: number
}): string {
  return `${pr.forgeHost}/${pr.owner}/${pr.repo}#${pr.number}`.toLowerCase()
}

/** The line's whole identity: older builds keep no saved field for it (strict storage refuses one). */
export function pullRequestEventClientMessageId(event: PullRequestEventIdentity): string {
  return `${ID_PREFIX}${pullRequestKey(event)}:${event.headSha.toLowerCase()}:${event.occurrence}`
}

export function parsePullRequestEventItemId(itemId: string): PullRequestEventIdentity | null {
  const identity = parseAgentJournalItemKey(itemId)
  if (identity?.provider !== 'orca') {
    return null
  }
  const match = ID_PATTERN.exec(identity.clientMessageId)
  if (!match) {
    return null
  }
  const [, forgeHost, owner, repo, number, headSha, occurrence] = match
  return {
    forgeHost: forgeHost!,
    owner: owner!,
    repo: repo!,
    number: Number(number),
    headSha: headSha!,
    occurrence: Number(occurrence)
  }
}

export function pullRequestEventShortSha(headSha: string): string {
  return headSha.slice(0, 7)
}

export function pullRequestEventPullRequestUrl(event: PullRequestEventIdentity): string {
  return `https://${event.forgeHost}/${event.owner}/${event.repo}/pull/${event.number}`
}

export function pullRequestEventCommitUrl(event: PullRequestEventIdentity): string {
  return `https://${event.forgeHost}/${event.owner}/${event.repo}/commit/${event.headSha}`
}

/** The text every client shows; newer desktops redraw it with links from the item's identity. */
export function pullRequestEventText(
  verdict: PullRequestEventVerdict,
  pr: { repo: string; number: number; headSha: string }
): string {
  const lead = verdict === 'failure' ? 'CI failing on' : 'CI green on'
  return `${lead} ${pr.repo}#${pr.number} at ${pullRequestEventShortSha(pr.headSha)}`
}

/** A CI result line: a client that doesn't show them drops the whole row. */
export function isPullRequestEventMessage(message: NativeChatMessage): boolean {
  return (
    message.role === 'system' &&
    message.blocks.some(
      (block) => block.type === 'text' && block.presentation === PULL_REQUEST_EVENT_PRESENTATION
    )
  )
}

/** Rows and their turn keys without CI lines, index-aligned as the transcript slots expect. */
export function withoutPullRequestEventRows(rows: {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}): { messages: readonly NativeChatMessage[]; turnKeys: readonly (string | undefined)[] } {
  const patched = withoutPullRequestEventRevision(rows)
  if (patched) {
    return patched
  }
  if (!rows.messages.some(isPullRequestEventMessage)) {
    filteredRows.set(rows.messages, { turnKeys: rows.turnKeys, filtered: rows, kept: null })
    return rows
  }
  const messages: NativeChatMessage[] = []
  const turnKeys: (string | undefined)[] = []
  const kept: number[] = []
  rows.messages.forEach((message, index) => {
    if (isPullRequestEventMessage(message)) {
      kept.push(-1)
    } else {
      kept.push(messages.length)
      messages.push(message)
      turnKeys.push(rows.turnKeys[index])
    }
  })
  const filtered = { messages, turnKeys }
  filteredRows.set(rows.messages, { turnKeys: rows.turnKeys, filtered, kept })
  return filtered
}

// Per filtered list: the turn keys it was filtered with, what it gave, and each row's place in it.
const filteredRows = new WeakMap<
  readonly NativeChatMessage[],
  {
    turnKeys: readonly (string | undefined)[]
    filtered: { messages: readonly NativeChatMessage[]; turnKeys: readonly (string | undefined)[] }
    /** Each row's index in the filtered rows, or -1 for a dropped CI line; null when none dropped. */
    kept: readonly number[] | null
  }
>()

/** A list revised in place from one already filtered, with the same turns, is filtered by
 *  replacing only its revised rows, so a streaming reply costs no pass over history. */
function withoutPullRequestEventRevision(rows: {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}): { messages: readonly NativeChatMessage[]; turnKeys: readonly (string | undefined)[] } | null {
  const revision = revisedInPlace(rows.messages)
  const prior = revision && filteredRows.get(revision.from)
  if (!revision || !prior || prior.turnKeys !== rows.turnKeys) {
    return null
  }
  if (prior.kept === null) {
    if (revision.at.some((index) => isPullRequestEventMessage(rows.messages[index]!))) {
      return null
    }
    filteredRows.set(rows.messages, prior)
    return rows
  }
  const messages = prior.filtered.messages.slice()
  const positions: number[] = []
  for (const index of revision.at) {
    const at = prior.kept[index]!
    const message = rows.messages[index]!
    if (isPullRequestEventMessage(message) !== (at === -1)) {
      return null
    }
    if (at !== -1) {
      messages[at] = message
      positions.push(at)
    }
  }
  noteRevisedInPlace(messages, prior.filtered.messages, positions)
  const filtered = { messages, turnKeys: prior.filtered.turnKeys }
  filteredRows.set(rows.messages, { turnKeys: rows.turnKeys, filtered, kept: prior.kept })
  return filtered
}

/** Messages without CI lines; the same array when there's nothing to drop, so identity checks hold. */
export function withoutPullRequestEventMessages<Messages extends readonly NativeChatMessage[]>(
  messages: Messages
): Messages | NativeChatMessage[] {
  let kept: NativeChatMessage[] | null = null
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]!
    if (isPullRequestEventMessage(message)) {
      kept ??= messages.slice(0, index)
    } else {
      kept?.push(message)
    }
  }
  return kept ?? messages
}

function singlePullRequestEventBlock(message: NativeChatMessage): NativeChatTextBlock | null {
  if (message.role !== 'system' || message.blocks.length !== 1) {
    return null
  }
  const [block] = message.blocks
  return block?.type === 'text' && block.presentation === PULL_REQUEST_EVENT_PRESENTATION
    ? block
    : null
}

function buildFoldedPullRequestEventMessage(
  group: readonly { message: NativeChatMessage; block: NativeChatTextBlock }[]
): NativeChatMessage {
  const first = group[0]!
  const last = group.at(-1)!
  let latestTimestamp: number | null = null
  const entries: PullRequestEventGroupEntry[] = []
  for (const { message, block } of group) {
    const at = block.ciResultAt ?? message.timestamp
    if (at !== null && (latestTimestamp === null || at > latestTimestamp)) {
      latestTimestamp = at
    }
    if (block.pullRequestEventGroup && block.pullRequestEventGroup.length > 0) {
      entries.push(...block.pullRequestEventGroup)
    } else {
      entries.push({ messageId: message.id, block, timestamp: message.timestamp })
    }
  }
  const summary = summarizePullRequestEventGroup(entries)
  return {
    ...first.message,
    timestamp: latestTimestamp ?? last.message.timestamp,
    blocks: [
      {
        ...last.block,
        tone: summary.failing ? 'failure' : 'success',
        ...(latestTimestamp !== null ? { ciResultAt: latestTimestamp } : {}),
        pullRequestEventGroup: entries
      }
    ]
  }
}

function hasAdjacentPullRequestEvents(
  messages: readonly NativeChatMessage[],
  turnKeys?: readonly (string | undefined)[]
): boolean {
  let previousWasEvent = false
  for (let index = 0; index < messages.length; index++) {
    const isEvent = singlePullRequestEventBlock(messages[index]!) !== null
    if (isEvent && previousWasEvent && (!turnKeys || turnKeys[index] === turnKeys[index - 1])) {
      return true
    }
    previousWasEvent = isEvent
  }
  return false
}

// Per folded list: the turn keys it was folded with, its result, and each input row's target slot.
const foldedRows = new WeakMap<
  readonly NativeChatMessage[],
  {
    turnKeys: readonly (string | undefined)[]
    folded: { messages: readonly NativeChatMessage[]; turnKeys: readonly (string | undefined)[] }
    /** Each row's index in the folded rows, or -1 if merged into a group; null when unchanged. */
    slots: readonly number[] | null
  }
>()

function foldPullRequestEventRevision(rows: {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}): { messages: readonly NativeChatMessage[]; turnKeys: readonly (string | undefined)[] } | null {
  const revision = revisedInPlace(rows.messages)
  const prior = revision && foldedRows.get(revision.from)
  if (!revision || !prior || prior.turnKeys !== rows.turnKeys) {
    return null
  }
  if (prior.slots === null) {
    if (revision.at.some((index) => singlePullRequestEventBlock(rows.messages[index]!) !== null)) {
      return null
    }
    foldedRows.set(rows.messages, prior)
    return rows
  }
  const messages = prior.folded.messages.slice()
  const positions: number[] = []
  for (const index of revision.at) {
    const slot = prior.slots[index]!
    const message = rows.messages[index]!
    if (slot === -1 || singlePullRequestEventBlock(message) !== null) {
      return null
    }
    messages[slot] = message
    positions.push(slot)
  }
  noteRevisedInPlace(messages, prior.folded.messages, positions)
  const folded = { messages, turnKeys: prior.folded.turnKeys }
  foldedRows.set(rows.messages, { turnKeys: rows.turnKeys, folded, slots: prior.slots })
  return folded
}

/** Folds 2+ consecutive CI result lines within the same turn slot into one expandable summary row. */
export function foldPullRequestEventRows(rows: {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
}): { messages: readonly NativeChatMessage[]; turnKeys: readonly (string | undefined)[] } {
  const patched = foldPullRequestEventRevision(rows)
  if (patched) {
    return patched
  }
  if (!hasAdjacentPullRequestEvents(rows.messages, rows.turnKeys)) {
    foldedRows.set(rows.messages, { turnKeys: rows.turnKeys, folded: rows, slots: null })
    return rows
  }
  const messages: NativeChatMessage[] = []
  const turnKeys: (string | undefined)[] = []
  const slots: number[] = []
  let index = 0
  while (index < rows.messages.length) {
    const first = rows.messages[index]!
    const firstBlock = singlePullRequestEventBlock(first)
    if (!firstBlock) {
      slots.push(messages.length)
      messages.push(first)
      turnKeys.push(rows.turnKeys[index])
      index += 1
      continue
    }
    const group: { message: NativeChatMessage; block: NativeChatTextBlock }[] = [
      { message: first, block: firstBlock }
    ]
    const turnKey = rows.turnKeys[index]
    let next = index + 1
    while (next < rows.messages.length && rows.turnKeys[next] === turnKey) {
      const nextMessage = rows.messages[next]!
      const nextBlock = singlePullRequestEventBlock(nextMessage)
      if (!nextBlock) {
        break
      }
      group.push({ message: nextMessage, block: nextBlock })
      next += 1
    }
    if (group.length === 1) {
      slots.push(messages.length)
      messages.push(first)
      turnKeys.push(turnKey)
    } else {
      for (let offset = 0; offset < group.length; offset++) {
        slots.push(-1)
      }
      messages.push(buildFoldedPullRequestEventMessage(group))
      turnKeys.push(turnKey)
    }
    index = next
  }
  const folded = { messages, turnKeys }
  foldedRows.set(rows.messages, { turnKeys: rows.turnKeys, folded, slots })
  return folded
}

/** Folds 2+ consecutive CI result lines into one summary row; returns the same array if unchanged. */
export function foldPullRequestEventMessages<Messages extends readonly NativeChatMessage[]>(
  messages: Messages
): Messages | NativeChatMessage[] {
  if (!hasAdjacentPullRequestEvents(messages)) {
    return messages
  }
  const result: NativeChatMessage[] = []
  let index = 0
  while (index < messages.length) {
    const first = messages[index]!
    const firstBlock = singlePullRequestEventBlock(first)
    if (!firstBlock) {
      result.push(first)
      index += 1
      continue
    }
    const group: { message: NativeChatMessage; block: NativeChatTextBlock }[] = [
      { message: first, block: firstBlock }
    ]
    let next = index + 1
    while (next < messages.length) {
      const nextMessage = messages[next]!
      const nextBlock = singlePullRequestEventBlock(nextMessage)
      if (!nextBlock) {
        break
      }
      group.push({ message: nextMessage, block: nextBlock })
      next += 1
    }
    result.push(group.length === 1 ? first : buildFoldedPullRequestEventMessage(group))
    index = next
  }
  return result
}

export type PullRequestEventGroupPullRequestSummary = {
  key: string
  event: PullRequestEventIdentity
  failing: boolean
  count: number
}

export type PullRequestEventGroupSummary = {
  totalCount: number
  failing: boolean
  pullRequests: readonly PullRequestEventGroupPullRequestSummary[]
  failingPullRequests: readonly PullRequestEventGroupPullRequestSummary[]
  greenPullRequests: readonly PullRequestEventGroupPullRequestSummary[]
}

/** Latest status per distinct pull request in a folded CI burst (newer commits supersede older ones). */
export function summarizePullRequestEventGroup(
  entries: readonly PullRequestEventGroupEntry[]
): PullRequestEventGroupSummary {
  const byPR = new Map<string, PullRequestEventGroupPullRequestSummary>()
  let unparsedFailure = false
  for (const entry of entries) {
    const failing = entry.block.tone === 'failure'
    const event = parsePullRequestEventItemId(entry.messageId)
    if (!event) {
      if (failing) {
        unparsedFailure = true
      }
      continue
    }
    const key = pullRequestKey(event)
    const existing = byPR.get(key)
    byPR.set(key, {
      key,
      event,
      failing,
      count: (existing?.count ?? 0) + 1
    })
  }
  const pullRequests = Array.from(byPR.values())
  const failingPullRequests = pullRequests.filter((pr) => pr.failing)
  const greenPullRequests = pullRequests.filter((pr) => !pr.failing)
  return {
    totalCount: entries.length,
    failing: failingPullRequests.length > 0 || (pullRequests.length === 0 && unparsedFailure),
    pullRequests,
    failingPullRequests,
    greenPullRequests
  }
}

const MAX_LISTED_PULL_REQUESTS = 3

/** Formats `orca#88155, #88194, #89142` when all share one repo, or `repo#n` each across repos. */
export function formatPullRequestGroupNames(
  pullRequests: readonly PullRequestEventGroupPullRequestSummary[],
  maxListed = MAX_LISTED_PULL_REQUESTS
): string {
  if (pullRequests.length === 0) {
    return ''
  }
  const shown = pullRequests.slice(0, maxListed)
  const first = shown[0]!.event
  const sameRepo = shown.every(
    ({ event }) =>
      event.forgeHost.toLowerCase() === first.forgeHost.toLowerCase() &&
      event.owner.toLowerCase() === first.owner.toLowerCase() &&
      event.repo.toLowerCase() === first.repo.toLowerCase()
  )
  const labels = shown.map(({ event }, index) =>
    sameRepo && index > 0 ? `#${event.number}` : `${event.repo}#${event.number}`
  )
  const remaining = pullRequests.length - shown.length
  return remaining > 0 ? `${labels.join(', ')} +${remaining}` : labels.join(', ')
}
