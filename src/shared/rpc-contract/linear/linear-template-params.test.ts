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

describe('Linear create empty descriptions', () => {
  it.each([
    ['CreateIssue', CreateIssue, { teamId: 'team-1', title: 'Title' }, 'description'],
    ['LinearIssueCreate', LinearIssueCreate, { title: 'Title' }, 'body']
  ] as const)(
    '%s keeps explicit empty %s while omitted and whitespace-only stay omitted',
    (_name, schema, base, field) => {
      expect(schema.parse({ ...base, [field]: '' })[field]).toBe('')
      expect(schema.parse(base)[field]).toBeUndefined()
      expect(schema.parse({ ...base, [field]: '   ' })[field]).toBeUndefined()
      expect(schema.parse({ ...base, [field]: ' \n\t' })[field]).toBeUndefined()
      expect(schema.parse({ ...base, [field]: '  text  ' })[field]).toBe('  text  ')
    }
  )
})

describe('LinearIssueCreate whitespace-only body', () => {
  it('treats whitespace-only body as omitted while keeping explicit empty', () => {
    expect(LinearIssueCreate.parse({ title: 'Title', body: '   ' }).body).toBeUndefined()
    expect(LinearIssueCreate.parse({ title: 'Title', body: ' \n\t' }).body).toBeUndefined()
    expect(LinearIssueCreate.parse({ title: 'Title', body: '' }).body).toBe('')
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
    'rejects blank and malformed %s values while trimming valid strings, preserving omission, and keeping explicit null',
    (field, message) => {
      for (const value of ['', '   ']) {
        const result = LinearIssueCreate.safeParse({ ...base, [field]: value })
        expect(result.success).toBe(false)
        expect(result.error?.issues[0]?.message).toBe(message)
      }
      for (const value of [42, true]) {
        expect(LinearIssueCreate.safeParse({ ...base, [field]: value }).success).toBe(false)
      }
      expect(LinearIssueCreate.parse({ ...base, [field]: '  selector-1  ' })[field]).toBe(
        'selector-1'
      )
      expect(LinearIssueCreate.parse({ ...base, [field]: null })[field]).toBeNull()
      expect(LinearIssueCreate.parse(base)[field]).toBeUndefined()
    }
  )

  it('keeps explicit null estimate and due date while rejecting malformed values', () => {
    const cleared = LinearIssueCreate.parse({ ...base, estimate: null, dueDate: null })
    expect(cleared.estimate).toBeNull()
    expect(cleared.dueDate).toBeNull()
    expect(LinearIssueCreate.parse({ ...base, estimate: 3, dueDate: '2026-01-31' })).toMatchObject({
      estimate: 3,
      dueDate: '2026-01-31'
    })
    expect(LinearIssueCreate.safeParse({ ...base, estimate: -1 }).success).toBe(false)
    expect(LinearIssueCreate.safeParse({ ...base, dueDate: '31-01-2026' }).success).toBe(false)
    const omitted = LinearIssueCreate.parse(base)
    expect(omitted.estimate).toBeUndefined()
    expect(omitted.dueDate).toBeUndefined()
  })
})
