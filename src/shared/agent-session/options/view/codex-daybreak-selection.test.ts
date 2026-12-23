import { expect, it } from 'vitest'
import { getAgentSessionOptionLaunchCatalog } from '../agent-session-option-catalog'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import {
  createStructuredAgentSessionOptionState,
  commitStructuredAgentSessionOptionValues
} from '../structured-agent-session-options'
import {
  canSetStructuredAgentSessionOption,
  structuredAgentSessionOptionSnapshot
} from './structured-agent-session-option-snapshot'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionOptionView
} from './structured-agent-session-option-view'

const seed = getAgentSessionOptionLaunchCatalog('codex')

it('preserves accepted Blue input for host verification when the picker loses its listing', () => {
  const state = commitStructuredAgentSessionOptionValues(
    createStructuredAgentSessionOptionState('codex', seed),
    { model: 'alpha', cyberAccessProgram: 'daybreakBlue' }
  )
  const program = structuredAgentSessionOptionSnapshot(state).find(
    (row) => row.id === 'cyberAccessProgram'
  )
  expect(program?.valueSource).toBe('unknown')
  expect(canSetStructuredAgentSessionOption(state, 'cyberAccessProgram', 'daybreakBlue')).toBe(
    false
  )
  expect(canSetStructuredAgentSessionOption(state, 'cyberAccessProgram', 'standard')).toBe(true)
  expect(structuredAgentSessionMessageSendControl(state, true).selection).toEqual({
    model: 'alpha',
    cyberAccessProgram: 'daybreakBlue'
  })
})

it('retires a previous Blue pick on a model change before the next host read', () => {
  const controller = createStructuredSessionSelectionController(() => {})
  const blue = controller.issue('cyberAccessProgram', 'daybreakBlue', 'alpha')
  controller.settle(blue, { kind: 'accepted', options: { cyberAccessProgram: 'daybreakBlue' } })
  const pick = (model: string) => controller.issue('model', model, model)
  controller.settle(pick('beta'), { kind: 'refused' })
  expect(controller.overlay().cyberAccessProgram).toBe('daybreakBlue')
  controller.settle(pick('beta'), {
    kind: 'accepted',
    options: { model: 'beta', cyberAccessProgram: 'standard' }
  })
  expect(controller.overlay().cyberAccessProgram).not.toBe('daybreakBlue')
  controller.settle(pick('alpha'), {
    kind: 'accepted',
    options: { model: 'alpha', cyberAccessProgram: 'standard' }
  })
  const base = commitStructuredAgentSessionOptionValues(
    createStructuredAgentSessionOptionState('codex', seed),
    { model: 'alpha', cyberAccessProgram: 'daybreakBlue' }
  )
  const selection = () =>
    structuredAgentSessionMessageSendControl(
      structuredAgentSessionOptionView(base, undefined, controller.overlay()),
      true
    ).selection
  expect(selection()?.cyberAccessProgram).toBe('standard')
  controller.issue('cyberAccessProgram', 'daybreakBlue', 'alpha')
  expect(selection()?.cyberAccessProgram).toBe('daybreakBlue')
})
