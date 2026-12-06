import { expect, it } from 'vitest'
import { normalizeAgentStatusPayload } from '../contracts/agent-status-types'
import { carryWaitKind, hookWaitKind } from './agent-wait-kind'

it('maps the event that starts a wait to its kind', () => {
  expect(hookWaitKind('PermissionRequest', 'Bash')).toBe('approval')
  expect(hookWaitKind('Notification', 'Bash', 'permission_prompt')).toBe('approval')
  expect(hookWaitKind('PreToolUse', 'AskUserQuestion')).toBe('question')
  expect(hookWaitKind('PreToolUse', 'request_user_input')).toBe('question')
  // An elicitation keeps the previous tool's name; it is still a question.
  expect(hookWaitKind('Elicitation', 'Bash')).toBe('question')
  expect(hookWaitKind('Notification', 'Bash', 'elicitation_dialog')).toBe('question')
  // CodeBuddy reports AskUserQuestion as a permission prompt and rewrites toolName.
  expect(hookWaitKind('Notification', 'AskUserQuestion', 'permission_prompt')).toBe('question')
  expect(hookWaitKind('PermissionRequest', 'AskUserQuestion')).toBe('question')
  expect(hookWaitKind('PostToolUse', 'Bash')).toBeUndefined()
})

it('keeps the kind across re-published waiting rows and drops it when the wait ends', () => {
  const approval = { state: 'waiting' as const, waitKind: 'approval' as const }
  expect(carryWaitKind({ state: 'waiting' }, approval)).toBe('approval')
  expect(carryWaitKind({ state: 'waiting', waitKind: 'question' }, approval)).toBe('question')
  expect(carryWaitKind({ state: 'working' }, approval)).toBeUndefined()
  expect(carryWaitKind({ state: 'waiting' }, { state: 'working' })).toBeUndefined()
  expect(carryWaitKind({ state: 'waiting' }, undefined)).toBeUndefined()
})

it('keeps a valid waitKind only on waiting rows', () => {
  expect(normalizeAgentStatusPayload({ state: 'waiting', waitKind: 'approval' })?.waitKind).toBe(
    'approval'
  )
  expect(
    normalizeAgentStatusPayload({ state: 'waiting', waitKind: 'approve' })?.waitKind
  ).toBeUndefined()
  expect(
    normalizeAgentStatusPayload({ state: 'done', waitKind: 'approval' })?.waitKind
  ).toBeUndefined()
  expect(normalizeAgentStatusPayload({ state: 'waiting' })).not.toHaveProperty('waitKind')
})
