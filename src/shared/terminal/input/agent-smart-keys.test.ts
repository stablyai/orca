import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createHookListenerState } from '../../agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../agent-hook-listener/normalization/normalize-hook-payload'
import { resolveAgentSmartKeys } from './agent-smart-keys'

const WITH_ALWAYS = [['1'], ['2'], ['\x1b']]
const WITHOUT_ALWAYS = [['1'], ['\x1b']]

function keysFor(payload: Record<string, unknown>): (readonly string[])[] | undefined {
  const row = normalizeHookPayload(
    createHookListenerState(),
    'claude',
    {
      paneKey: 'tab-1:11111111-1111-4111-8111-111111111111',
      env: 'env-1',
      payload: JSON.stringify(payload)
    },
    'env-1'
  )
  return resolveAgentSmartKeys('claude', row?.payload)?.keys.map((key) => key.writes)
}

// Claude 2.1.301's recorded `touch first-file.txt` PermissionRequest (addDirectories + setMode).
const recordedRequest: Record<string, unknown> = readFileSync(
  join(__dirname, '../../__fixtures__/claude-permission-approve-deny-hooks.jsonl'),
  'utf8'
)
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line).payload)
  .find((payload) => payload.hook_event_name === 'PermissionRequest')

it('drops Always only when Claude sends an empty permission_suggestions list', () => {
  const recorded = recordedRequest.permission_suggestions
  const [addDirectories, setMode] = Array.isArray(recorded) ? recorded : []
  expect(addDirectories).toMatchObject({ type: 'addDirectories' })
  expect(setMode).toMatchObject({ type: 'setMode' })
  const addRules = {
    type: 'addRules',
    rules: [{ toolName: 'Bash', ruleContent: 'rm *' }],
    behavior: 'allow',
    destination: 'localSettings'
  }
  expect(keysFor(recordedRequest)).toEqual(WITH_ALWAYS)
  expect(keysFor({ ...recordedRequest, permission_suggestions: [addDirectories] })).toEqual(
    WITH_ALWAYS
  )
  expect(keysFor({ ...recordedRequest, permission_suggestions: [setMode] })).toEqual(WITH_ALWAYS)
  expect(keysFor({ ...recordedRequest, permission_suggestions: [addRules] })).toEqual(WITH_ALWAYS)
  // Claude 2.1.346 sends [] when option 2 is No or "switch to auto mode".
  expect(keysFor({ ...recordedRequest, permission_suggestions: [] })).toEqual(WITHOUT_ALWAYS)
  const { permission_suggestions: _omitted, ...withoutSuggestions } = recordedRequest
  expect(keysFor(withoutSuggestions)).toEqual(WITH_ALWAYS)
})

it('keeps Always for an approval envelope from a host that predates the noAlways marker', () => {
  const keys = resolveAgentSmartKeys('claude', {
    state: 'waiting',
    interactivePrompt: JSON.stringify({ approval: { tool: 'Bash', summary: 'rm -rf build' } })
  })?.keys.map((key) => key.writes)
  expect(keys).toEqual(WITH_ALWAYS)
})
