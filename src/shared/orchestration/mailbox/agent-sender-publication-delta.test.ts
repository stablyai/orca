import { describe, expect, it } from 'vitest'
import {
  sameAgentSenderContent,
  type AgentSenderAssociation,
  type AgentSenderPublication
} from './agent-sender-associations'
import {
  applyAgentSenderPublicationDelta,
  encodeAgentSenderPublicationDelta,
  WindowAgentSenderDeltaEncoder
} from './agent-sender-publication-delta'

function makeRow(i: number, suffix = ''): AgentSenderAssociation {
  return {
    identity: `orca_session_id:s-${i}${suffix}`,
    paneKey: `structured-agent-session-s-${i}${suffix}:leaf`,
    worktreeId: `wt-${i}`,
    sessionId: `s-${i}${suffix}`
  }
}

function makePublication(
  revision: number,
  associations: AgentSenderAssociation[],
  epoch = 'epoch-1',
  extras: Partial<
    Pick<AgentSenderPublication, 'principals' | 'attachments' | 'peerFingerprint'>
  > = {}
): AgentSenderPublication {
  return {
    associations,
    principals: extras.principals ?? [],
    attachments: extras.attachments ?? [],
    ...(extras.peerFingerprint ? { peerFingerprint: extras.peerFingerprint } : {}),
    revision: { epoch, revision }
  }
}

describe('agent-sender-publication-delta', () => {
  it('round-trips a small diff while preserving exact object references for unchanged rows', () => {
    const baseRows = Array.from({ length: 100 }, (_, i) => makeRow(i))
    const base = makePublication(1, baseRows)
    const replaced = makeRow(42, '-v2')
    const appended = makeRow(100)
    const nextRows = [...baseRows.slice(0, 42), replaced, ...baseRows.slice(43), appended]
    const next = makePublication(2, nextRows)

    const delta = encodeAgentSenderPublicationDelta(base, next)
    expect(delta).not.toBeNull()
    expect(delta!.associationRuns).toEqual([
      { kind: 'copy', start: 0, count: 42 },
      { kind: 'rows', rows: [replaced] },
      { kind: 'copy', start: 43, count: 57 },
      { kind: 'rows', rows: [appended] }
    ])

    const applied = applyAgentSenderPublicationDelta(base, base.revision, delta!)
    expect(applied).not.toBeNull()
    expect(sameAgentSenderContent(applied!, next)).toBe(true)
    expect(applied!.revision).toEqual(next.revision)
    expect(applied!.associations[0]).toBe(baseRows[0])
    expect(applied!.associations[99]).toBe(baseRows[99])
    expect(applied!.associations[42]).toBe(replaced)
  })

  it('returns null when churn exceeds half the publication or epochs differ', () => {
    const baseRows = Array.from({ length: 10 }, (_, i) => makeRow(i))
    const base = makePublication(1, baseRows, 'epoch-1')
    const allNew = makePublication(
      2,
      Array.from({ length: 10 }, (_, i) => makeRow(i, '-new')),
      'epoch-1'
    )
    expect(encodeAgentSenderPublicationDelta(base, allNew)).toBeNull()

    const newEpoch = makePublication(1, baseRows, 'epoch-2')
    expect(encodeAgentSenderPublicationDelta(base, newEpoch)).toBeNull()
  })

  it('rejects out-of-bounds or mismatched base revisions on apply', () => {
    const baseRows = Array.from({ length: 10 }, (_, i) => makeRow(i))
    const base = makePublication(1, baseRows)
    const next = makePublication(2, [...baseRows.slice(0, 9), makeRow(9, '-v2')])
    const delta = encodeAgentSenderPublicationDelta(base, next)!

    expect(
      applyAgentSenderPublicationDelta(base, { epoch: 'epoch-1', revision: 99 }, delta)
    ).toBeNull()
    expect(
      applyAgentSenderPublicationDelta(
        makePublication(1, baseRows.slice(0, 5)),
        base.revision,
        delta
      )
    ).toBeNull()
  })

  it('self-heals in WindowAgentSenderDeltaEncoder when base or generation mismatches', () => {
    const encoder = new WindowAgentSenderDeltaEncoder()
    const baseRows = Array.from({ length: 20 }, (_, i) => makeRow(i))
    const pub1 = makePublication(1, baseRows)
    const pub2 = makePublication(2, [...baseRows.slice(0, 19), makeRow(19, '-v2')])
    const pub3 = makePublication(3, [
      ...baseRows.slice(0, 18),
      makeRow(18, '-v2'),
      makeRow(19, '-v2')
    ])

    let tracked = 0
    const r1 = encoder.encodeReply(1, 'gen-1', undefined, { agentSenderAssociations: pub1 }, () => {
      tracked++
    })
    expect(r1.agentSenderAssociations).toBe(pub1)
    expect(r1.agentSenderDelta).toBeUndefined()
    expect(tracked).toBe(1)

    const r2 = encoder.encodeReply(
      1,
      'gen-1',
      pub1.revision,
      { agentSenderAssociations: pub2 },
      () => {
        tracked++
      }
    )
    expect(r2.agentSenderAssociations).toBeUndefined()
    expect(r2.agentSenderDelta?.revision).toEqual(pub2.revision)
    expect(tracked).toBe(1)

    // Renderer missed pub2 and still reports pub1.revision -> encoder falls back to full pub3.
    const r3 = encoder.encodeReply(
      1,
      'gen-1',
      pub1.revision,
      { agentSenderAssociations: pub3 },
      () => {
        tracked++
      }
    )
    expect(r3.agentSenderAssociations).toBe(pub3)
    expect(r3.agentSenderDelta).toBeUndefined()
  })
})
