import { describe, expect, it, vi } from 'vitest'
import { structuredAgentSessionSeedCatalog } from '../model-catalog/structured-agent-session-seed-catalog'
import { createStructuredSessionSelectionController } from '../selection/structured-agent-session-selection-operations'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../structured-agent-session-options'
import { structuredAgentSessionShownSnapshot } from '../view/structured-agent-session-option-view'
import { createStructuredAgentSessionOptionsWriteOwner } from './structured-agent-session-options-write-owner'

const PRESET = 'gajae-code/team'
const MODEL = 'synlab/plain-b'

/** A chat running `running`, whose writes land in `sent` and whose person answers `answer`. */
function openChat(running: string, answer: boolean, confirmed = true) {
  const sent: [string, string][] = []
  const ask = vi.fn(async () => answer)
  const seed = structuredAgentSessionSeedCatalog('gajae-code')
  const view = applyStructuredAgentSessionOptions(
    createStructuredAgentSessionOptionState('gajae-code', seed),
    seed,
    {
      models: [
        { id: PRESET, label: 'Team', isDefault: false, efforts: [] },
        { id: MODEL, label: 'Plain B', isDefault: false, efforts: [], savesAgentDefault: true }
      ],
      current: { model: running, confirmed: confirmed ? ['model'] : [] },
      rewind: { supported: false, reason: 'unsupported' }
    }
  )
  const controller = createStructuredSessionSelectionController(() => {})
  const writer = createStructuredAgentSessionOptionsWriteOwner(() => ({
    controller,
    record: view.record,
    view,
    snapshot: structuredAgentSessionShownSnapshot(view),
    ready: true,
    providerStarting: false,
    existingChat: true,
    isCurrentContext: () => true,
    confirmAgentDefault: ask,
    flush: () =>
      controller.flush(async ({ key, value }) => {
        sent.push([key, value])
        return { kind: 'accepted', options: { [key]: value } }
      }),
    revalidate: () => {},
    revalidateOn: 'settled'
  }))
  return { sent, ask, pick: (model: string) => writer.setOption('model', model) }
}

describe('picking a model the agent saves as its own default', () => {
  it('sends the agreement ahead of the pick once the person agrees', async () => {
    const chat = openChat(PRESET, true)
    expect(await chat.pick(MODEL)).toBe(true)
    expect(chat.sent).toEqual([
      ['agentDefaultModelConsent', MODEL],
      ['model', MODEL]
    ])
  })

  it('sends nothing when the person cancels', async () => {
    const chat = openChat(PRESET, false)
    expect(await chat.pick(MODEL)).toBe(false)
    expect(chat.sent).toEqual([])
  })

  it('asks for a saved model the agent never confirmed running', async () => {
    const chat = openChat(MODEL, false, false)
    expect(await chat.pick(MODEL)).toBe(false)
    expect(chat.sent).toEqual([])
  })

  it.each([
    ['a preset', MODEL, PRESET],
    ['the model already running', MODEL, MODEL]
  ])('asks nothing for %s', async (_name, running, value) => {
    const chat = openChat(running, false)
    expect(await chat.pick(value)).toBe(true)
    expect(chat.ask).not.toHaveBeenCalled()
    expect(chat.sent).toEqual([['model', value]])
  })
})
