import { describe, expect, it } from 'vitest'
import { isValidChartSlug, normalizeChartSlug } from './chart-slug'
import { CHART_YAML_MAX_BYTES, parseChartFromYaml, serializeChartToYaml } from './chart-yaml-codec'
import type { OrchestrationChartBlueprint } from './chart-schema'

describe('chart-slug', () => {
  it('validates safe cross-platform slugs and rejects traversal or reserved names', () => {
    expect(isValidChartSlug('core-review-team')).toBe(true)
    expect(isValidChartSlug('a')).toBe(true)
    expect(isValidChartSlug('../escape')).toBe(false)
    expect(isValidChartSlug('foo/bar')).toBe(false)
    expect(isValidChartSlug('foo\\bar')).toBe(false)
    expect(isValidChartSlug('con')).toBe(false)
    expect(isValidChartSlug('nul')).toBe(false)
    expect(isValidChartSlug('com1')).toBe(false)
    expect(normalizeChartSlug('CON')).toBe('chart-con')
    expect(normalizeChartSlug('My Review Team!')).toBe('my-review-team')
  })
})

describe('chart-yaml-codec', () => {
  it('round-trips hierarchy and gated pipeline blueprints without loss', () => {
    const blueprint: OrchestrationChartBlueprint = {
      schemaVersion: 1,
      id: 'chart_pipeline_1',
      slug: 'feature-pipeline',
      name: 'Feature Pipeline',
      shape: 'pipeline',
      scope: 'project',
      projectId: 'proj_1',
      seats: [
        {
          id: 'research',
          role: 'Researcher',
          agentId: 'codex',
          model: 'gpt-5',
          brief: 'Map impacted files',
          workspaceMode: 'current',
          position: { x: 40, y: 120 }
        },
        {
          id: 'review',
          role: 'Reviewer',
          agentId: 'claude',
          brief: 'Review diff',
          workspaceMode: 'new-child',
          keepOpen: true,
          position: { x: 320, y: 120 }
        }
      ],
      edges: [
        {
          id: 'edge_1',
          source: 'research',
          target: 'review',
          kind: 'handoff',
          gate: {
            enabled: true,
            maxRejectRounds: 2,
            criteria: 'Must include test evidence'
          }
        }
      ],
      updatedAt: '2026-12-08T12:00:00.000Z'
    }

    const yaml = serializeChartToYaml(blueprint)
    const parsed = parseChartFromYaml(yaml)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.blueprint).toEqual(blueprint)
    }
  })

  it('rejects oversized YAML, invalid syntax with line numbers, and invalid agent ids', () => {
    const oversized = 'a'.repeat(CHART_YAML_MAX_BYTES + 1)
    const oversizedResult = parseChartFromYaml(oversized)
    expect(oversizedResult.ok).toBe(false)

    const syntaxBad = 'name: test\nseats:\n  - id: [unclosed'
    const syntaxResult = parseChartFromYaml(syntaxBad)
    expect(syntaxResult.ok).toBe(false)
    if (!syntaxResult.ok) {
      expect(syntaxResult.errors[0]?.line).toBeTypeOf('number')
    }

    const badAgent = serializeChartToYaml({
      schemaVersion: 1,
      id: 'c1',
      slug: 'bad-agent',
      name: 'Bad Agent',
      shape: 'hierarchy',
      scope: 'profile',
      seats: [
        {
          id: 's1',
          role: 'Lead',
          agentId: 'claude',
          brief: '',
          workspaceMode: 'current',
          position: { x: 0, y: 0 }
        }
      ],
      edges: [],
      updatedAt: '2026-12-08T00:00:00.000Z'
    }).replace('agentId: claude', 'agentId: nonexistent-agent-cli')
    const badAgentResult = parseChartFromYaml(badAgent)
    expect(badAgentResult.ok).toBe(false)
  })
})
