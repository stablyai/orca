import { describe, expect, it } from 'vitest'
import { CreateIssue } from './linear-params'
import { LinearIssueCreate } from './linear-agent-access-params'

describe('Linear create params', () => {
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

describe('CreateIssue project and assignee IDs', () => {
  const base = { teamId: 'team-1', title: 'Title' }

  it.each(['projectId', 'assigneeId'] as const)(
    'rejects blank and non-string %s values while preserving explicit null and trimming strings',
    (field) => {
      const message = field === 'projectId' ? 'Invalid project ID' : 'Invalid assignee ID'
      for (const value of ['', '   ']) {
        const result = CreateIssue.safeParse({ ...base, [field]: value })
        expect(result.success).toBe(false)
        expect(result.error?.issues[0]?.message).toBe(message)
      }
      for (const value of [42, true]) {
        expect(CreateIssue.safeParse({ ...base, [field]: value }).success).toBe(false)
      }
      expect(CreateIssue.parse({ ...base, [field]: null })[field]).toBeNull()
      expect(CreateIssue.parse({ ...base, [field]: '  id-1  ' })[field]).toBe('id-1')
      expect(CreateIssue.parse(base)[field]).toBeUndefined()
    }
  )
})

describe('LinearIssueCreate project and assignee selectors', () => {
  const base = { title: 'Title' }

  it.each([
    ['projectInput', 'Invalid project selector'],
    ['assignee', 'Invalid assignee selector']
  ] as const)(
    'rejects blank and malformed %s values while trimming valid strings and preserving omission',
    (field, message) => {
      for (const value of ['', '   ']) {
        const result = LinearIssueCreate.safeParse({ ...base, [field]: value })
        expect(result.success).toBe(false)
        expect(result.error?.issues[0]?.message).toBe(message)
      }
      for (const value of [42, null, true]) {
        expect(LinearIssueCreate.safeParse({ ...base, [field]: value }).success).toBe(false)
      }
      expect(LinearIssueCreate.parse({ ...base, [field]: '  selector-1  ' })[field]).toBe(
        'selector-1'
      )
      expect(LinearIssueCreate.parse(base)[field]).toBeUndefined()
    }
  )
})
