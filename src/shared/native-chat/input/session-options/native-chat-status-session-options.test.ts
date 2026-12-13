import { expect, it, vi } from 'vitest'
import { getAgentSessionOptionCatalog } from '../../../agent-session/options/agent-session-option-catalog'
import { createNativeChatPtySessionOptions } from './native-chat-pty-session-options'
import {
  takeNativeChatStatusReport,
  type NativeChatStatusReportMemory
} from './native-chat-status-session-options'

const claude = getAgentSessionOptionCatalog('claude')!

function chip(scopeKey: string, dispatchCommand: () => Promise<void> = async () => {}) {
  const memory: NativeChatStatusReportMemory = new Map()
  const surface = createNativeChatPtySessionOptions({
    agent: 'claude',
    scopeKey,
    mode: 'live',
    modelLabel: 'Model',
    dispatchCommand
  })!
  const report = (model: string, effort: string, sessionId = 'session-a') => {
    const reported = takeNativeChatStatusReport(memory, scopeKey, 'claude', claude, claude.models, {
      model,
      providerSession: { id: sessionId, effort }
    })
    if (reported) {
      surface.reportSessionOptions(reported.values, reported.forNewModel)
    }
  }
  const shown = (id: string) => {
    const kind = surface.getSnapshot().find((row) => row.id === id)?.kind
    return kind?.type === 'select' ? kind.currentValue : undefined
  }
  return { surface, report, shown }
}

it('shows the live Claude effort with its model and follows an /effort change', () => {
  const { report, shown } = chip('status-report-effort')
  report('claude-opus-5-5', 'low')
  expect([shown('model'), shown('effort')]).toEqual(['opus', 'low'])
  report('claude-opus-5-5', 'max')
  expect([shown('model'), shown('effort')]).toEqual(['opus', 'max'])
})

it('keeps a newer model pick when only the reported effort changes', async () => {
  const { surface, report, shown } = chip('status-report-pick')
  report('claude-opus-5-5', 'high')
  await surface.setOption('model', 'sonnet')
  // The hook model stays on Opus until the Stop read; a tool hook already names the new effort.
  report('claude-opus-5-5', 'low')
  expect([shown('model'), shown('effort')]).toEqual(['sonnet', 'low'])
})

it('reports a restarted session afresh, even on the same model', async () => {
  const { surface, report, shown } = chip('status-report-restart')
  report('claude-opus-5-5', 'high')
  await surface.setOption('model', 'sonnet')
  report('claude-opus-5-5', 'high', 'session-b')
  expect(shown('model')).toBe('opus')
})

it('keeps a newer effort pick when only the reported model changes', async () => {
  const { surface, report, shown } = chip('status-report-effort-pick')
  report('claude-opus-5-5', 'high')
  await surface.setOption('model', 'sonnet')
  await surface.setOption('effort', 'low')
  // The statusline confirms Sonnet before a hook reports the new effort.
  report('claude-sonnet-5-5', 'high')
  expect([shown('model'), shown('effort')]).toEqual(['sonnet', 'low'])
})

it('checks a reported effort against the model the session switched to, not the hook model', async () => {
  const { surface, report, shown } = chip('status-report-effort-target')
  report('claude-haiku-5-5', 'high')
  await surface.setOption('model', 'sonnet')
  // Hooks still name Haiku, which offers no effort, while Sonnet runs at Max.
  report('claude-haiku-5-5', 'max')
  expect([shown('model'), shown('effort')]).toEqual(['sonnet', 'max'])
})

it('shows the live effort on a model picked in the chip once the session confirms it', async () => {
  const { surface, report, shown } = chip('status-report-confirmed-pick')
  report('claude-opus-5-5', 'max')
  await surface.setOption('model', 'sonnet')
  report('claude-sonnet-5-5', 'max')
  expect([shown('model'), shown('effort')]).toEqual(['sonnet', 'max'])
})

it('keeps an effort the session reports while a chip model pick is still being sent', async () => {
  let sent: (() => void) | undefined
  const { surface, report, shown } = chip(
    'status-report-mid-dispatch',
    () => new Promise<void>((resolve) => (sent = resolve))
  )
  report('claude-opus-5-5', 'high')
  const pick = surface.setOption('model', 'sonnet')
  await vi.waitFor(() => expect(sent).toBeDefined())
  report('claude-sonnet-5-5', 'max')
  sent!()
  await pick
  expect([shown('model'), shown('effort')]).toEqual(['sonnet', 'max'])
})

it('disambiguates duplicate provider routes, preserves selected route across bare hook reports, and switches on explicit routes or restart', async () => {
  const scopeKey = 'status-report-provider-routes'
  const models = [
    { id: 'opus', label: 'Opus', options: claude.models[1].options },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', options: claude.models[2].options },
    {
      id: 'provider-a/claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      resolvedModel: 'claude-sonnet-5-5',
      options: claude.models[2].options
    },
    {
      id: 'provider-b/claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      resolvedModel: 'claude-sonnet-5-5',
      options: claude.models[2].options
    }
  ]
  const memory: NativeChatStatusReportMemory = new Map()
  const dispatched: string[] = []
  const surface = createNativeChatPtySessionOptions({
    agent: 'claude',
    scopeKey,
    initialModels: models,
    mode: 'live',
    modelLabel: 'Model',
    dispatchCommand: async (command) => {
      dispatched.push(command)
    }
  })!
  const modelChoices = () => {
    const kind = surface.getSnapshot().find((row) => row.id === 'model')?.kind
    return kind?.type === 'select' ? kind.choices : []
  }
  const shownModel = () => {
    const kind = surface.getSnapshot().find((row) => row.id === 'model')?.kind
    return kind?.type === 'select' ? kind.currentValue : undefined
  }
  expect(modelChoices().map((choice) => [choice.value, choice.label])).toEqual([
    ['opus', 'Opus'],
    ['claude-sonnet-5-5', 'Sonnet 5.5 (claude-sonnet-5-5)'],
    ['provider-a/claude-sonnet-5-5', 'Sonnet 5.5 (provider-a)'],
    ['provider-b/claude-sonnet-5-5', 'Sonnet 5.5 (provider-b)']
  ])

  await surface.setOption('model', 'provider-b/claude-sonnet-5-5')
  expect(dispatched).toEqual(['/model provider-b/claude-sonnet-5-5'])

  const report = (model: string, sessionId = 'session-a', effort?: string) => {
    const reported = takeNativeChatStatusReport(
      memory,
      scopeKey,
      'claude',
      claude,
      models,
      { model, providerSession: { id: sessionId, ...(effort ? { effort } : {}) } },
      shownModel()
    )
    if (reported) {
      surface.reportSessionOptions(reported.values, reported.forNewModel)
    }
  }
  const shownEffort = () => {
    const kind = surface.getSnapshot().find((row) => row.id === 'effort')?.kind
    return kind?.type === 'select' ? kind.currentValue : undefined
  }
  // Bare upstream model id from the same session keeps the selected provider route.
  report('claude-sonnet-5-5', 'session-a', 'high')
  expect(shownModel()).toBe('provider-b/claude-sonnet-5-5')

  // Even before discovery arrives (seed list only), a bare report never downgrades the cached route.
  const seedReport = takeNativeChatStatusReport(
    memory,
    scopeKey,
    'claude',
    claude,
    claude.models,
    { model: 'claude-sonnet-5-5', providerSession: { id: 'session-a', effort: 'high' } },
    shownModel()
  )
  expect(seedReport).toBeNull()
  expect(shownModel()).toBe('provider-b/claude-sonnet-5-5')

  // Picking a different model (opus) must not be reverted by the stale bare (or dated) sonnet report when effort changes.
  await surface.setOption('model', 'opus')
  report('claude-sonnet-5-5', 'session-a', 'low')
  expect([shownModel(), shownEffort()]).toEqual(['opus', 'low'])
  report('claude-sonnet-5-5-20260514', 'session-a', 'medium')
  expect([shownModel(), shownEffort()]).toEqual(['opus', 'medium'])

  // An explicit different provider route switches immediately.
  report('provider-a/claude-sonnet-5-5', 'session-a', 'medium')
  expect(shownModel()).toBe('provider-a/claude-sonnet-5-5')

  // A restarted session resets instead of inheriting the previous session's route.
  report('claude-sonnet-5-5', 'session-b', 'medium')
  expect(shownModel()).toBe('claude-sonnet-5-5')
})
