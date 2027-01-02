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

const OTHER_PRESET = 'gajae-code/other'
const ROLE = 'pi/executor'

/** A chat running `running`, whose writes land in `sent` and whose person answers `answer`. */
function openChat(
  running: string,
  answer: boolean | Promise<boolean>,
  { confirmed = true, listed = true }: { confirmed?: boolean; listed?: boolean } = {}
) {
  const sent: [string, string][] = []
  const ask = vi.fn(async () => answer)
  const seed = structuredAgentSessionSeedCatalog('gajae-code')
  const initial = createStructuredAgentSessionOptionState('gajae-code', seed)
  const answerWith = (from: typeof initial, hasListing: boolean) =>
    applyStructuredAgentSessionOptions(from, seed, {
      models: [
        { id: PRESET, label: 'Team', isDefault: false, efforts: [] },
        { id: OTHER_PRESET, label: 'Other Team', isDefault: false, efforts: [] },
        {
          id: MODEL,
          label: 'Plain B',
          isDefault: false,
          efforts: [],
          ...(hasListing ? { savesAgentDefault: true as const } : {})
        },
        { id: ROLE, label: 'Executor', isDefault: false, efforts: [] }
      ],
      current: { model: running, confirmed: confirmed ? ['model'] : [] },
      rewind: { supported: false, reason: 'unsupported' }
    })
  let view = answerWith(initial, listed)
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
  return {
    sent,
    ask,
    pick: (model: string) => writer.setOption('model', model),
    finishListing: () => {
      view = answerWith(view, true)
    },
    detach: writer.detach
  }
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
    const chat = openChat(MODEL, false, { confirmed: false })
    expect(await chat.pick(MODEL)).toBe(false)
    expect(chat.sent).toEqual([])
  })

  it.each([MODEL, ROLE])('requires consent for the unannotated fallback row %s', async (model) => {
    const cancelled = openChat(PRESET, false, { listed: false })
    expect(await cancelled.pick(model)).toBe(false)
    expect(cancelled.sent).toEqual([])
    const approved = openChat(PRESET, true, { listed: false })
    expect(await approved.pick(model)).toBe(true)
    expect(approved.sent).toEqual([
      ['agentDefaultModelConsent', model],
      ['model', model]
    ])
  })

  it('sends one agreement and model when the listing arrives during the decision', async () => {
    const decision = Promise.withResolvers<boolean>()
    const chat = openChat(PRESET, decision.promise, { listed: false })
    const pick = chat.pick(MODEL)
    expect(chat.sent).toEqual([])
    chat.finishListing()
    decision.resolve(true)
    expect(await pick).toBe(true)
    expect(chat.ask).toHaveBeenCalledTimes(1)
    expect(chat.sent).toEqual([
      ['agentDefaultModelConsent', MODEL],
      ['model', MODEL]
    ])
  })

  it('does not ask again or send twice for a duplicate pending pick', async () => {
    const decision = Promise.withResolvers<boolean>()
    const chat = openChat(PRESET, decision.promise)
    const pick = chat.pick(MODEL)
    expect(await chat.pick(MODEL)).toBe(false)
    decision.resolve(true)
    expect(await pick).toBe(true)
    expect(chat.ask).toHaveBeenCalledTimes(1)
    expect(chat.sent).toEqual([
      ['agentDefaultModelConsent', MODEL],
      ['model', MODEL]
    ])
  })

  it('does not overwrite a newer preset after a delayed approval', async () => {
    const decision = Promise.withResolvers<boolean>()
    const chat = openChat(PRESET, decision.promise)
    const pick = chat.pick(MODEL)
    expect(await chat.pick(OTHER_PRESET)).toBe(true)
    decision.resolve(true)
    expect(await pick).toBe(false)
    expect(chat.sent).toEqual([['model', OTHER_PRESET]])
  })

  it('drops approval after detaching from the chat', async () => {
    const decision = Promise.withResolvers<boolean>()
    const chat = openChat(PRESET, decision.promise)
    const pick = chat.pick(MODEL)
    chat.detach()
    decision.resolve(true)
    expect(await pick).toBe(false)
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
