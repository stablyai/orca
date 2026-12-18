import { expect, it } from 'vitest'
import { shownAgentSessionInteractionMode } from './agent-session-interaction-mode'

it('shows a saved agent mode over the running one, and the running one only while unpicked', () => {
  // An agent that lists its own modes keeps a saved one across reconnects.
  expect(shownAgentSessionInteractionMode('goal', 'default', true)).toBe('goal')
  expect(shownAgentSessionInteractionMode('goal', undefined, true)).toBe('goal')
  // Unpicked, the chat follows the mode the agent reports it switched to.
  expect(shownAgentSessionInteractionMode(undefined, 'plan', true)).toBe('plan')
  expect(shownAgentSessionInteractionMode(undefined, undefined, true)).toBe('default')
  // Build/Plan agents never show another agent's mode id.
  expect(shownAgentSessionInteractionMode('goal', undefined, false)).toBe('default')
  expect(shownAgentSessionInteractionMode(undefined, 'goal', false)).toBe('default')
  expect(shownAgentSessionInteractionMode('plan', undefined, false)).toBe('plan')
})
