import { describe, expect, it } from 'vitest'
import { formatRoutineList } from '../../cli/cloud/cloud-routines'
import { ROUTINE_AGENTS, RoutineSchema, isRetiredRoutineAgent } from './cloud-api-routine-types'

// A routine saved while gemini was an Orca agent: the cloud still runs it, so reads must keep it.
const STORED_GEMINI_ROUTINE = {
  id: 'rtn_g1',
  name: 'Gemini triage',
  projectId: null,
  repo: { url: 'https://github.com/acme/api', ref: null },
  enabled: true,
  trigger: { kind: 'webhook', urlHint: null },
  agent: 'gemini',
  prompt: 'Triage new issues',
  postResults: 'comment',
  nextRunAt: null,
  lastRun: null,
  createdBy: 'u_1',
  createdByName: 'Ada',
  createdAt: 1,
  updatedAt: 1
}

describe('a stored routine on a retired agent', () => {
  it('parses with its agent unchanged and lists', () => {
    const routine = RoutineSchema.parse(STORED_GEMINI_ROUTINE)
    expect(routine.agent).toBe('gemini')
    expect(isRetiredRoutineAgent(routine.agent)).toBe(true)
    expect(formatRoutineList({ routines: [routine] }, 2)).toMatch(/rtn_g1 +Gemini triage +Webhook/)
  })

  it('keeps its agent through an edit of another field', () => {
    const edited = RoutineSchema.parse({
      ...RoutineSchema.parse(STORED_GEMINI_ROUTINE),
      name: 'Renamed'
    })
    expect(edited).toMatchObject({ name: 'Renamed', agent: 'gemini' })
  })

  it('is not offered for a new or changed routine', () => {
    expect(ROUTINE_AGENTS).not.toContain('gemini')
    expect(isRetiredRoutineAgent('claude')).toBe(false)
  })
})
