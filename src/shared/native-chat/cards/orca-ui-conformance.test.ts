import { describe, expect, it } from 'vitest'
import spec from './__fixtures__/a2ui-v1-spec-cases.json'
import { validateOrcaUiMessage } from './orca-ui-block'
import { ORCA_UI_UNSUPPORTED_COMPONENTS, type OrcaUiMessage } from './orca-ui-catalog'
import { applyOrcaUiMessages, orcaUiSurfaceIssues, type OrcaUiSurfaces } from './orca-ui-surface'

// The A2UI v1.0 repo's own schema cases (basic catalog) and its basic-catalog examples.
type Case = { file: string; description: string; valid: boolean; data: unknown }
const cases = spec.cases as Case[]
const examples = spec.examples as Record<string, unknown[]>

describe('A2UI v1.0 conformance', () => {
  it.each(cases.map((c) => [`${c.file}: ${c.description}`, c] as const))('%s', (_, c) => {
    const result = validateOrcaUiMessage(c.data, 0)
    expect('message' in result).toBe(c.valid)
    for (const issue of 'issues' in result ? result.issues : []) {
      expect(issue.path).toMatch(/^\/(?:[^/]*(?:\/[^/]*)*)?$/)
    }
  })

  it.each(Object.entries(examples))('example %s builds with no problems', (_, messages) => {
    const surfaces: OrcaUiSurfaces = new Map()
    const valid: OrcaUiMessage[] = []
    messages.forEach((raw, index) => {
      const result = validateOrcaUiMessage(raw, index)
      expect('issues' in result ? result.issues : []).toEqual([])
      if ('message' in result) {
        valid.push(result.message)
      }
    })
    expect(applyOrcaUiMessages(surfaces, valid)).toEqual([])
    for (const surface of surfaces.values()) {
      // Remote images and the components Orca leaves out are the only things it refuses.
      const refused = orcaUiSurfaceIssues(surface).filter(
        (issue) =>
          !issue.path.endsWith('/url') &&
          !(issue.path.endsWith('/component') && /isn't available/.test(issue.message))
      )
      expect(refused).toEqual([])
    }
  })

  it('points a validation error at the field, as the spec error path does', () => {
    const result = validateOrcaUiMessage(
      {
        version: '1.0',
        updateComponents: {
          surfaceId: 's',
          components: [{ id: 'root', component: 'Text', text: 'hi', variant: 'h1' }]
        }
      },
      2
    )
    expect(result).toEqual({
      issues: [
        expect.objectContaining({
          code: 'VALIDATION_FAILED',
          surfaceId: 's',
          path: '/updateComponents/components/0/variant',
          messageIndex: 2
        })
      ]
    })
    expect(ORCA_UI_UNSUPPORTED_COMPONENTS.has('Modal')).toBe(true)
  })
})
