import { expect, it } from 'vitest'
import type { AgentSessionOptionCatalog } from '../catalog-providers/agent-session-option-catalog-types'
import {
  applyStructuredAgentSessionOptions,
  commitStructuredAgentSessionOption,
  createStructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import {
  isOpenCodeMode,
  openCodeDefaultAgents,
  structuredAgentSessionInteractionDescriptor
} from './agent-session-interaction-mode'

const EMPTY_CATALOG: AgentSessionOptionCatalog = { models: [], modelApply: {} }

it('accepts OpenCode agent IDs up to the execution options boundary', () => {
  expect(isOpenCodeMode(`opencode:${'a'.repeat(503)}`)).toBe(true)
  expect(isOpenCodeMode(`opencode:${'a'.repeat(504)}`)).toBe(false)
  expect(isOpenCodeMode('opencode:')).toBe(false)
})

it('does not coerce an unencodable active OpenCode agent to Build until the user picks one', () => {
  const initial = createStructuredAgentSessionOptionState('opencode', EMPTY_CATALOG)
  const applied = applyStructuredAgentSessionOptions(initial, EMPTY_CATALOG, {
    models: [],
    current: {
      openCodeAgents: {
        currentLabel: 'Long Agent',
        choices: openCodeDefaultAgents
      }
    }
  })
  const descriptor = structuredAgentSessionInteractionDescriptor(applied)
  expect(descriptor).toMatchObject({
    id: 'interactionMode',
    description: 'Applies to the next message',
    valueSource: 'unknown',
    settable: true,
    kind: {
      type: 'select',
      placeholder: 'Long Agent',
      choices: openCodeDefaultAgents
    }
  })
  expect(descriptor?.kind.type === 'select' ? descriptor.kind.currentValue : undefined).toBe(
    undefined
  )

  const picked = commitStructuredAgentSessionOption(applied, 'interactionMode', 'default')
  const pickedDescriptor = structuredAgentSessionInteractionDescriptor(picked)
  expect(
    pickedDescriptor?.kind.type === 'select' ? pickedDescriptor.kind.currentValue : undefined
  ).toBe('default')
})
