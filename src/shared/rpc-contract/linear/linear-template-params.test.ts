import { describe, expect, it } from 'vitest'
import { CreateIssue } from './linear-params'
import { LinearIssueCreate } from './linear-agent-access-params'

describe('Linear template ID params', () => {
  it.each([
    ['CreateIssue', CreateIssue, { teamId: 'team-1', title: 'Title' }],
    ['LinearIssueCreate', LinearIssueCreate, { title: 'Title' }]
  ] as const)(
    '%s rejects malformed template IDs instead of falling back',
    (_name, schema, base) => {
      for (const templateId of ['', '   ', 42, null, true]) {
        const result = schema.safeParse({ ...base, templateId })
        expect(result.success).toBe(false)
      }
    }
  )

  it.each([
    ['CreateIssue', CreateIssue, { teamId: 'team-1', title: 'Title' }],
    ['LinearIssueCreate', LinearIssueCreate, { title: 'Title' }]
  ] as const)('%s trims a valid template ID and rejects conflicts', (_name, schema, base) => {
    expect(schema.parse({ ...base, templateId: '  template-1  ' }).templateId).toBe('template-1')
    expect(schema.safeParse({ ...base, useDefaultTemplate: false }).success).toBe(true)
    expect(schema.safeParse({ ...base, templateId: 'template-1' }).success).toBe(true)
    expect(
      schema.safeParse({ ...base, templateId: 'template-1', useDefaultTemplate: true }).success
    ).toBe(false)
  })
})
