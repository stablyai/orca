import { describe, expect, it } from 'vitest'
import { buildChartDraftPrompt, parseChartDraftResponse } from './chart-draft-prompt'

describe('chart-draft-prompt', () => {
  it('wraps user input safely inside untrusted delimiters', () => {
    const prompt = buildChartDraftPrompt({
      prompt: 'Planner -> Builder -> Reviewer with test gate',
      shape: 'pipeline',
      availableAgents: ['codex', 'claude']
    })
    expect(prompt).toContain(
      '<user_description>\nPlanner -> Builder -> Reviewer with test gate\n</user_description>'
    )
    expect(prompt).toContain('Allowed agentId values: codex, claude')
    expect(prompt).toContain('"handoff"')
  })

  it('extracts JSON from fenced markdown and prose, sanitizing unknown agents and missing defaults', () => {
    const raw = `Here is your requested chart:

\`\`\`json
{
  "name": "PR Review Pipeline",
  "seats": [
    { "id": "architect 1", "role": "Planner", "agentId": "unknown-llm", "brief": "Plan work." },
    { "id": "coder", "role": "Implementer", "agentId": "claude", "brief": "Write code.", "workspaceMode": "new-child" }
  ],
  "edges": [
    {
      "id": "e1",
      "source": "architect 1",
      "target": "coder",
      "kind": "manages",
      "gate": { "enabled": true, "maxRejectRounds": 9, "criteria": "Tests pass" }
    }
  ]
}
\`\`\`

Let me know if you want edits.`

    const parsed = parseChartDraftResponse(raw, {
      targetShape: 'pipeline',
      fallbackAgentId: 'codex'
    })
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(parsed.blueprint.slug).toBe('pr-review-pipeline')
    expect(parsed.blueprint.shape).toBe('pipeline')
    expect(parsed.blueprint.seats[0]).toMatchObject({
      id: 'architect-1',
      agentId: 'codex',
      workspaceMode: 'current'
    })
    expect(parsed.blueprint.edges[0]).toMatchObject({
      source: 'architect-1',
      target: 'coder',
      kind: 'handoff',
      gate: { enabled: true, maxRejectRounds: 5, criteria: 'Tests pass' }
    })
  })

  it('rejects cyclic drafts, multi-manager hierarchies, empty drafts, and invalid JSON', () => {
    const cyclic = parseChartDraftResponse(
      JSON.stringify({
        name: 'Cycle Team',
        seats: [
          { id: 'a', role: 'A', agentId: 'codex', brief: 'A' },
          { id: 'b', role: 'B', agentId: 'claude', brief: 'B' }
        ],
        edges: [
          { id: 'e1', source: 'a', target: 'b', kind: 'handoff' },
          { id: 'e2', source: 'b', target: 'a', kind: 'handoff' }
        ]
      }),
      { targetShape: 'pipeline' }
    )
    expect(cyclic.ok).toBe(false)

    const multiManager = parseChartDraftResponse(
      JSON.stringify({
        name: 'Two Bosses',
        seats: [
          { id: 'boss1', role: 'Boss 1', agentId: 'codex', brief: '' },
          { id: 'boss2', role: 'Boss 2', agentId: 'codex', brief: '' },
          { id: 'worker', role: 'Worker', agentId: 'claude', brief: '' }
        ],
        edges: [
          { id: 'e1', source: 'boss1', target: 'worker', kind: 'manages' },
          { id: 'e2', source: 'boss2', target: 'worker', kind: 'manages' }
        ]
      }),
      { targetShape: 'hierarchy' }
    )
    expect(multiManager.ok).toBe(false)

    expect(
      parseChartDraftResponse('{"name":"Empty","seats":[],"edges":[]}', { targetShape: 'pipeline' })
        .ok
    ).toBe(false)
    expect(parseChartDraftResponse('No JSON here at all', { targetShape: 'hierarchy' }).ok).toBe(
      false
    )
  })

  it('terminates on repeated 64-char seat/edge IDs and allocates independent draft IDs', () => {
    const longId = 'a'.repeat(64)
    const rawSameIds = JSON.stringify({
      name: 'Review Pipeline',
      slug: 'review-pipeline',
      seats: [
        { id: longId, role: 'First', agentId: 'claude', brief: 'First' },
        { id: longId, role: 'Second', agentId: 'claude', brief: 'Second' },
        { id: 'start', role: 'Start', agentId: 'claude', brief: 'Start' },
        { id: 'sink', role: 'Sink', agentId: 'claude', brief: 'Sink' }
      ],
      edges: [
        { id: longId, source: 'start', target: longId, kind: 'handoff' },
        { id: longId, source: 'start', target: 'sink', kind: 'handoff' }
      ]
    })
    const first = parseChartDraftResponse(rawSameIds, { targetShape: 'pipeline' })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    expect(first.blueprint.seats.slice(0, 2).map((s) => s.id)).toEqual([
      longId,
      `${longId.slice(0, 62)}_2`
    ])
    expect(first.blueprint.edges.map((e) => e.id)).toEqual([longId, `${longId.slice(0, 62)}_2`])

    const second = parseChartDraftResponse(rawSameIds, { targetShape: 'pipeline' })
    expect(second.ok).toBe(true)
    if (second.ok) {
      expect(second.blueprint.id).not.toBe(first.blueprint.id)
    }
  })
})
