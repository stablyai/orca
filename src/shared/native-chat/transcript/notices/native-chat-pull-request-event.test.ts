import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import { noteRevisedInPlace } from '../../../agent-session/view/revised-in-place-lists'
import type { NativeChatMessage } from '../../native-chat-types'
import {
  PULL_REQUEST_EVENT_PRESENTATION,
  foldPullRequestEventMessages,
  foldPullRequestEventRows,
  formatPullRequestGroupNames,
  pullRequestEventClientMessageId,
  pullRequestEventText,
  summarizePullRequestEventGroup
} from './native-chat-pull-request-event'

function makePrEvent(
  pr: number,
  sha: string,
  verdict: 'success' | 'failure',
  ts: number,
  repo = 'orca'
): NativeChatMessage {
  const identity = {
    forgeHost: 'github.com',
    owner: 'stablyai',
    repo,
    number: pr,
    headSha: sha,
    occurrence: 1
  }
  return {
    id: agentJournalItemKey({
      provider: 'orca',
      clientMessageId: pullRequestEventClientMessageId(identity)
    }),
    role: 'system',
    source: 'transcript',
    timestamp: ts,
    blocks: [
      {
        type: 'text',
        presentation: PULL_REQUEST_EVENT_PRESENTATION,
        tone: verdict,
        text: pullRequestEventText(verdict, identity),
        ciResultAt: ts
      }
    ]
  }
}

function makeAssistant(id: string, text: string, ts: number): NativeChatMessage {
  return {
    id,
    role: 'assistant',
    source: 'transcript',
    timestamp: ts,
    blocks: [{ type: 'text', text }]
  }
}

describe('pull request event folding', () => {
  it('returns the same reference when there are no consecutive CI result lines', () => {
    const messages = [
      makeAssistant('a1', 'hello', 100),
      makePrEvent(88155, 'aaaaaaa1111111', 'success', 200),
      makeAssistant('a2', 'world', 300)
    ]
    const turnKeys = ['t1', undefined, 't2']
    expect(foldPullRequestEventMessages(messages)).toBe(messages)
    const rows = { messages, turnKeys }
    expect(foldPullRequestEventRows(rows)).toBe(rows)
  })

  it('folds consecutive CI lines in the same turn slot and keeps older failures superseded by newer green commits', () => {
    const e1 = makePrEvent(88155, 'aaaaaaa1111111', 'failure', 100)
    const e2 = makePrEvent(88155, 'bbbbbbb2222222', 'success', 200)
    const e3 = makePrEvent(89142, 'ccccccc3333333', 'success', 300)
    const e4 = makePrEvent(89142, 'ddddddd4444444', 'success', 400)
    const assistant = makeAssistant('a1', 'done', 50)

    const folded = foldPullRequestEventMessages([assistant, e1, e2, e3, e4])
    expect(folded).toHaveLength(2)
    expect(folded[0]).toBe(assistant)
    expect(folded[1]!.id).toBe(e1.id)
    expect(folded[1]!.timestamp).toBe(400)

    const block = folded[1]!.blocks[0]
    if (!block || block.type !== 'text') {
      throw new Error('Expected folded text block')
    }
    expect(block.tone).toBe('success')
    expect(block.ciResultAt).toBe(400)
    expect(block.pullRequestEventGroup?.map((entry) => entry.messageId)).toEqual([
      e1.id,
      e2.id,
      e3.id,
      e4.id
    ])

    const summary = summarizePullRequestEventGroup(block.pullRequestEventGroup!)
    expect(summary.totalCount).toBe(4)
    expect(summary.failing).toBe(false)
    expect(summary.pullRequests).toHaveLength(2)
    expect(formatPullRequestGroupNames(summary.greenPullRequests)).toBe('orca#88155, #89142')
  })

  it('keeps failing status when any distinct PR latest commit is failing and separates different turn keys', () => {
    const e1 = makePrEvent(88155, 'aaaaaaa1111111', 'failure', 100)
    const e2 = makePrEvent(88194, 'bbbbbbb2222222', 'success', 200)
    const e3 = makePrEvent(89142, 'ccccccc3333333', 'success', 300, 'docs')

    const rows = foldPullRequestEventRows({
      messages: [e1, e2, e3],
      turnKeys: ['t1', 't1', 't2']
    })
    expect(rows.messages).toHaveLength(2)
    expect(rows.turnKeys).toEqual(['t1', 't2'])

    const groupedBlock = rows.messages[0]!.blocks[0]
    if (!groupedBlock || groupedBlock.type !== 'text') {
      throw new Error('Expected grouped text block')
    }
    expect(groupedBlock.tone).toBe('failure')
    const summary = summarizePullRequestEventGroup(groupedBlock.pullRequestEventGroup!)
    expect(summary.failing).toBe(true)
    expect(summary.failingPullRequests.map((pr) => pr.event.number)).toEqual([88155])
    expect(summary.greenPullRequests.map((pr) => pr.event.number)).toEqual([88194])
    expect(
      formatPullRequestGroupNames([
        summary.failingPullRequests[0]!,
        {
          key: 'github.com/stablyai/docs#89142',
          event: {
            forgeHost: 'github.com',
            owner: 'stablyai',
            repo: 'docs',
            number: 89142,
            headSha: 'ccccccc3333333',
            occurrence: 1
          },
          failing: false,
          count: 1
        }
      ])
    ).toBe('orca#88155, docs#89142')
  })

  it('reuses folded rows on in-place streaming revisions of non-CI messages', () => {
    const e1 = makePrEvent(88155, 'aaaaaaa1111111', 'success', 100)
    const e2 = makePrEvent(88194, 'bbbbbbb2222222', 'success', 200)
    const a1 = makeAssistant('a1', 'working', 300)
    const turnKeys = [undefined, undefined, 't1']

    const firstInput = [e1, e2, a1]
    const firstFolded = foldPullRequestEventRows({ messages: firstInput, turnKeys })
    expect(firstFolded.messages).toHaveLength(2)

    const a1Updated = makeAssistant('a1', 'working hard', 310)
    const nextInput = [e1, e2, a1Updated]
    noteRevisedInPlace(nextInput, firstInput, [2])
    const nextFolded = foldPullRequestEventRows({ messages: nextInput, turnKeys })

    expect(nextFolded.messages).toHaveLength(2)
    expect(nextFolded.messages[0]).toBe(firstFolded.messages[0])
    expect(nextFolded.messages[1]).toBe(a1Updated)
  })
})
