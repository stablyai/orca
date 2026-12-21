import { describe, expect, it } from 'vitest'
import { agentSessionFailureWords } from '../../../agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import type { AgentJournalCardSubmission } from '../../../agent-session/requests/agent-session-queued-submission'
import { structuredAgentSessionCommandTurn } from '../../../agent-session/view/structured-agent-session-command-turn-identity'
import { readAgentJournalTurn } from '../../../agent-session/lifecycle/records/agent-session-turn-record'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  latestNativeChatOrcaStopCut,
  nativeChatTurnScanNeedsOlderRows
} from './native-chat-orca-stop-cut'
import {
  latestNativeChatTurnItemIdSinceSend,
  latestNativeChatUsageLimitCut,
  latestUnresolvedNativeChatUsageLimitCut
} from './native-chat-usage-limit-cut'

// A long turn's own turn row sits below the hydrated tail; only the host's latestTurn names it.
const TURN = 'turn-long'

/** A usage-limited turn completes with a failure; an Orca stop interrupts it with no verdict. */
function latestTurn(
  end: 'failure' | 'interruption',
  turnId: string = TURN
): AgentSessionLatestTurn {
  return {
    itemId: TURN,
    observedAt: 1000,
    turn: {
      turnId,
      ...(end === 'failure'
        ? { state: 'completed', outcome: 'failure' }
        : { state: 'interrupted' }),
      completedAt: 1500
    }
  }
}

function toolRow(sequence: number): AgentJournalRenderItem {
  return {
    itemId: `tool-${sequence}`,
    revision: 1,
    sequence,
    observedAt: 1000 + sequence,
    turnScope: { kind: 'turn', turnItemId: TURN },
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'working' }] }
  }
}

const usageLimitRow: AgentJournalRenderItem = {
  itemId: 'usage-limit',
  revision: 1,
  sequence: 200,
  observedAt: 1500,
  turnScope: { kind: 'turn', turnItemId: TURN },
  body: {
    kind: 'status',
    tone: 'warning',
    ...agentSessionFailureWords(
      { kind: 'usageLimitReached', usageLimit: { window: 'session', resetsAt: 9000 } },
      { surface: 'row', agentName: 'Claude' }
    )
  }
}

const orcaStopRow: AgentJournalRenderItem = {
  itemId: 'orca-stop',
  revision: 1,
  sequence: 200,
  observedAt: 1500,
  turnScope: { kind: 'turn', turnItemId: TURN },
  body: { kind: 'status', tone: 'neutral', text: 'Stopped', orcaStop: { cause: 'update' } }
}

const tail = (last: AgentJournalRenderItem) => [toolRow(198), toolRow(199), last]

const sendRow: AgentJournalRenderItem = {
  itemId: agentJournalSubmissionKey('send-1'),
  revision: 1,
  sequence: 201,
  observedAt: 2000,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'next' }] }
}

describe('cuts of a turn whose turn row predates the loaded tail', () => {
  it('reads the usage-limit cut and current turn from the host latestTurn', () => {
    const items = tail(usageLimitRow)
    const turn = latestTurn('failure')
    const cut = { turnItemId: TURN, resetsAt: 9000, window: 'session', turnEndedAt: 1500 }
    expect(latestNativeChatUsageLimitCut(items, [], undefined, turn)).toEqual(cut)
    expect(latestUnresolvedNativeChatUsageLimitCut(items, [], undefined, turn)).toEqual(cut)
    expect(latestNativeChatTurnItemIdSinceSend(items, [], turn)).toBe(TURN)
    expect(latestNativeChatUsageLimitCut(items, [])).toBeNull()
  })

  it('reads the Orca-stop cut from the host latestTurn', () => {
    expect(
      latestNativeChatOrcaStopCut(tail(orcaStopRow), [], undefined, latestTurn('interruption'))
    ).toEqual({ turnItemId: TURN, cause: 'update' })
  })

  it('gives no cut once a newer send is in the journal, though latestTurn still names the cut turn', () => {
    const items = [...tail(usageLimitRow), sendRow]
    const turn = latestTurn('failure')
    const accepted: AgentJournalCardSubmission[] = [
      { clientMessageId: 'send-1', dispatchState: 'accepted' }
    ]
    expect(latestNativeChatUsageLimitCut(items, accepted, undefined, turn)).toBeNull()
    expect(latestUnresolvedNativeChatUsageLimitCut(items, accepted, undefined, turn)).toBeNull()
    expect(latestNativeChatTurnItemIdSinceSend(items, accepted, turn)).toBeNull()
  })

  it('gives a long conversation command turn no cut, as when its entry is loaded', () => {
    const { turnId } = structuredAgentSessionCommandTurn('compact-1')
    const limited = latestTurn('failure', turnId)
    expect(latestNativeChatUsageLimitCut(tail(usageLimitRow), [], undefined, limited)).toBeNull()
    expect(
      latestUnresolvedNativeChatUsageLimitCut(tail(usageLimitRow), [], undefined, limited)
    ).toBeNull()
    expect(
      latestNativeChatOrcaStopCut(
        tail(orcaStopRow),
        [],
        undefined,
        latestTurn('interruption', turnId)
      )
    ).toBeNull()
    expect(latestNativeChatTurnItemIdSinceSend(tail(usageLimitRow), [], limited)).toBe(TURN)
  })

  it('keeps only the unresolved cut while a send is pending', () => {
    const items = tail(usageLimitRow)
    const turn = latestTurn('failure')
    const pending: AgentJournalCardSubmission[] = [
      { clientMessageId: 'send-1', dispatchState: 'pending' }
    ]
    expect(latestNativeChatUsageLimitCut(items, pending, undefined, turn)).toBeNull()
    expect(
      latestUnresolvedNativeChatUsageLimitCut(items, pending, undefined, turn)?.turnItemId
    ).toBe(TURN)
  })

  it('clears cuts once a harness-switched divider follows the stopped turn', () => {
    const switchedRow: AgentJournalRenderItem = {
      itemId: 'harness-switch-1',
      revision: 1,
      sequence: 201,
      observedAt: 2000,
      body: {
        kind: 'status',
        tone: 'neutral',
        text: 'Switched from Claude to Pi',
        presentation: AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      }
    }
    const turn = latestTurn('failure')
    expect(
      latestNativeChatUsageLimitCut([...tail(usageLimitRow), switchedRow], [], undefined, turn)
    ).toBeNull()
    expect(
      latestUnresolvedNativeChatUsageLimitCut(
        [...tail(usageLimitRow), switchedRow],
        [],
        undefined,
        turn
      )
    ).toBeNull()
    expect(
      latestNativeChatOrcaStopCut(
        [...tail(orcaStopRow), switchedRow],
        [],
        undefined,
        latestTurn('interruption')
      )
    ).toBeNull()
  })
})

it('keeps the usage-limit cut through a wake turn that holds only its task notice', () => {
  const limitedTurn: AgentJournalRenderItem = {
    itemId: TURN,
    revision: 1,
    sequence: 197,
    observedAt: 1000,
    body: { kind: 'turn', ...latestTurn('failure').turn }
  }
  const wakeTurn: AgentJournalRenderItem = {
    itemId: 'wake',
    revision: 1,
    sequence: 201,
    observedAt: 2000,
    body: {
      kind: 'turn',
      turnId: 'wake',
      state: 'completed',
      outcome: 'success',
      completedAt: 2014,
      userItemId: 'wake'
    }
  }
  const inWake = (role: 'system' | 'assistant', sequence: number): AgentJournalRenderItem => ({
    itemId: `wake-${role}`,
    revision: 1,
    sequence,
    observedAt: 2000 + sequence,
    turnScope: { kind: 'turn', turnItemId: 'wake' },
    body: { kind: 'message', role, blocks: [{ type: 'text', text: 'task finished' }] }
  })
  const items = [limitedTurn, ...tail(usageLimitRow), wakeTurn, inWake('system', 202)]
  const cut = { turnItemId: TURN, resetsAt: 9000, turnEndedAt: 1500, window: 'session' }
  expect(latestNativeChatUsageLimitCut(items, [])).toEqual(cut)
  expect(latestUnresolvedNativeChatUsageLimitCut(items, [])).toEqual(cut)
  expect(latestNativeChatTurnItemIdSinceSend(items, [])).toBe(TURN)
  const answered = [...items, inWake('assistant', 203)]
  expect(latestNativeChatUsageLimitCut(answered, [])).toBeNull()
  expect(latestNativeChatTurnItemIdSinceSend(answered, [])).toBe('wake')

  // A long limited turn's own row predates the loaded tail, and the host's newest turn is the
  // wake turn, so only older rows can name the cut.
  const wakeLatest: AgentSessionLatestTurn = {
    itemId: 'wake',
    observedAt: 2000,
    turn: readAgentJournalTurn(wakeTurn.body)!
  }
  const pastWake = items.slice(1)
  expect(latestNativeChatUsageLimitCut(pastWake, [], undefined, wakeLatest)).toBeNull()
  expect(nativeChatTurnScanNeedsOlderRows(pastWake, [], wakeLatest)).toBe(true)
  expect(nativeChatTurnScanNeedsOlderRows(items, [], wakeLatest)).toBe(false)
  expect(nativeChatTurnScanNeedsOlderRows(answered.slice(1), [], wakeLatest)).toBe(false)
})
