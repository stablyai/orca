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

it('disambiguates duplicate provider routes, preserves selected routes safely, and applies deferred effort on discovery', async () => {
  const scopeKey = 'status-report-provider-routes'
  const arn = 'arn:aws:bedrock:us-east-1:123:inference-profile/us.anthropic.claude-sonnet'
  const sonnetOpts = claude.models[2].options
  const models = [
    { id: 'opus', label: 'Opus', options: claude.models[1].options },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', options: sonnetOpts },
    { id: 'claude-sonnet-5-5-20260601', label: 'Sonnet 5.5 (20260601)', options: sonnetOpts },
    {
      id: 'provider-a/claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      resolvedModel: 'claude-sonnet-5-5-20260514',
      options: sonnetOpts
    },
    {
      id: 'provider-b/claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      resolvedModel: 'claude-sonnet-5-5',
      options: sonnetOpts
    },
    { id: 'bedrock/sonnet', label: 'Bedrock Sonnet', resolvedModel: arn, options: sonnetOpts },
    { id: arn, label: 'Bedrock ARN', options: sonnetOpts }
  ]
  const memory: NativeChatStatusReportMemory = new Map()
  const dispatched: string[] = []
  const surface = createNativeChatPtySessionOptions({
    agent: 'claude',
    scopeKey,
    mode: 'live',
    modelLabel: 'Model',
    dispatchCommand: async (command) => {
      dispatched.push(command)
    }
  })!
  const shown = (id: 'model' | 'effort') => {
    const kind = surface.getSnapshot().find((row) => row.id === id)?.kind
    return kind?.type === 'select' ? kind.currentValue : undefined
  }
  const report = (model: string, sessionId = 'session-a', effort?: string, list = models) => {
    const reported = takeNativeChatStatusReport(
      memory,
      scopeKey,
      'claude',
      claude,
      list,
      { model, providerSession: { id: sessionId, ...(effort ? { effort } : {}) } },
      shown('model')
    )
    if (reported) {
      surface.reportSessionOptions(reported.values, reported.forNewModel)
    }
  }

  // Pre-discovery unlisted route + effort: model applies now, effort applies once discovery makes it available.
  report('provider-a/claude-sonnet-5-5', 'session-a', 'high', claude.models)
  expect([shown('model'), shown('effort')]).toEqual(['provider-a/claude-sonnet-5-5', undefined])
  surface.replaceModels(models)
  report('provider-a/claude-sonnet-5-5', 'session-a', 'high', models)
  expect([shown('model'), shown('effort')]).toEqual(['provider-a/claude-sonnet-5-5', 'high'])

  // Duplicate provider labels disambiguate while keeping choice values intact.
  const modelKind = surface.getSnapshot().find((row) => row.id === 'model')?.kind
  expect(
    modelKind?.type === 'select' && modelKind.choices.slice(0, 5).map((c) => [c.value, c.label])
  ).toEqual([
    ['opus', 'Opus'],
    ['claude-sonnet-5-5', 'Sonnet 5.5 (claude-sonnet-5-5)'],
    ['claude-sonnet-5-5-20260601', 'Sonnet 5.5 (20260601)'],
    ['provider-a/claude-sonnet-5-5', 'Sonnet 5.5 (provider-a)'],
    ['provider-b/claude-sonnet-5-5', 'Sonnet 5.5 (provider-b)']
  ])

  // Different dated release overrides prior route; bare upstream id preserves selected route.
  report('claude-sonnet-5-5-20260601', 'session-a', 'high')
  expect(shown('model')).toBe('claude-sonnet-5-5-20260601')
  await surface.setOption('model', 'provider-b/claude-sonnet-5-5')
  expect(dispatched).toEqual(['/model provider-b/claude-sonnet-5-5'])
  report('claude-sonnet-5-5', 'session-a', 'high')
  expect(shown('model')).toBe('provider-b/claude-sonnet-5-5')

  // Stale bare/dated reports never revert a newer pick (opus) when effort changes.
  await surface.setOption('model', 'opus')
  report('claude-sonnet-5-5', 'session-a', 'low')
  report('claude-sonnet-5-5-20260514', 'session-a', 'medium')
  expect([shown('model'), shown('effort')]).toEqual(['opus', 'medium'])

  // Exact Bedrock ARN report selects the ARN row instead of sticking to a prior alias, and session restart resets.
  await surface.setOption('model', 'bedrock/sonnet')
  report(arn, 'session-a', 'medium')
  expect(shown('model')).toBe(arn)
  report('claude-sonnet-5-5', 'session-b', 'medium')
  expect(shown('model')).toBe('claude-sonnet-5-5')
})
