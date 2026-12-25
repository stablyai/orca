import { describe, expect, it, vi } from 'vitest'
import { getAgentSessionOptionCatalog } from '../../../agent-session/options/agent-session-option-catalog'
import type { CatalogModel } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import {
  CLAUDE_WINDOW_SUFFIX_LISTINGS,
  claudeModelListing
} from '../../../agent-session/options/model-catalog/claude-model-list.test-fixture'
import { createNativeChatPtySessionOptions } from './native-chat-pty-session-options'
import {
  takeNativeChatStatusReport,
  type NativeChatStatusReportMemory
} from './native-chat-status-session-options'

const claude = getAgentSessionOptionCatalog('claude')!

function chip(
  scopeKey: string,
  {
    dispatchCommand = async () => {},
    listed
  }: { dispatchCommand?: () => Promise<void>; listed?: CatalogModel[] } = {}
) {
  const memory: NativeChatStatusReportMemory = new Map()
  const surface = createNativeChatPtySessionOptions({
    agent: 'claude',
    scopeKey,
    mode: 'live',
    modelLabel: 'Model',
    dispatchCommand,
    ...(listed ? { initialModels: listed } : {})
  })!
  const report = (model: string, effort?: string, sessionId = 'session-a') => {
    const models = listed ?? claude.models
    const currentModel = row('model')?.kind
    const reported = takeNativeChatStatusReport(
      memory,
      scopeKey,
      'claude',
      claude,
      models,
      {
        model,
        providerSession: { id: sessionId, effort }
      },
      currentModel?.type === 'select' ? currentModel.currentValue : undefined
    )
    if (reported) {
      surface.reportSessionOptions(reported.values, reported.forNewModel)
    }
  }
  const row = (id: string) => surface.getSnapshot().find((option) => option.id === id)
  const shown = (id: string) => row(id)?.kind.currentValue
  const source = (id: string) => row(id)?.valueSource
  return { surface, report, shown, source }
}

it('fills only the options a chat holds no value for from the launch', async () => {
  const launch = { model: 'opus', effort: 'high', fastMode: 'true' }
  const empty = chip('launch-fill-empty')
  empty.surface.fillAppliedSessionOptions(launch)
  expect([empty.shown('model'), empty.shown('effort'), empty.source('effort')]).toEqual([
    'opus',
    'high',
    'applied'
  ])
  // A toggle flips from what the chat believes, so an unconfirmed launch value is never its baseline.
  expect(empty.source('fastMode')).toBe('unknown')

  const picked = chip('launch-fill-pick')
  await picked.surface.setOption('effort', 'low')
  picked.surface.fillAppliedSessionOptions(launch)
  expect([picked.shown('effort'), picked.source('effort')]).toEqual(['low', 'dispatched'])

  // A launch naming no model lands its effort on the model the agent reported.
  const reported = chip('launch-fill-reported')
  reported.report('claude-opus-5-5')
  reported.surface.fillAppliedSessionOptions({ effort: 'high' })
  expect([reported.shown('effort'), reported.source('effort')]).toEqual(['high', 'applied'])
})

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
  // A host still on Haiku 4.5 lists it without effort levels.
  const listed = claude.models.map((model) =>
    model.id === 'haiku' ? { ...model, options: [] } : model
  )
  const { surface, report, shown } = chip('status-report-effort-target', { listed })
  report('claude-haiku-4-5', 'high')
  await surface.setOption('model', 'sonnet')
  // Hooks still name Haiku, which offers no effort, while Sonnet runs at Max.
  report('claude-haiku-4-5', 'max')
  expect([shown('model'), shown('effort')]).toEqual(['sonnet', 'max'])
})

it('shows the live effort on a model picked in the chip once the session confirms it', async () => {
  const { surface, report, shown } = chip('status-report-confirmed-pick')
  report('claude-opus-5-5', 'max')
  await surface.setOption('model', 'sonnet')
  report('claude-sonnet-5-5', 'max')
  expect([shown('model'), shown('effort')]).toEqual(['sonnet', 'max'])
})

describe('model-less Muse effort reports', () => {
  const muse = getAgentSessionOptionCatalog('muse')!

  function museChip(scopeKey: string) {
    const memory: NativeChatStatusReportMemory = new Map()
    const surface = createNativeChatPtySessionOptions({
      agent: 'muse',
      scopeKey,
      mode: 'live',
      modelLabel: 'Model',
      dispatchCommand: async () => {}
    })!
    const report = (effort?: string, sessionId = 'muse-session-a') => {
      const reported = takeNativeChatStatusReport(memory, scopeKey, 'muse', muse, muse.models, {
        providerSession: { id: sessionId, effort }
      })
      if (reported) {
        surface.reportSessionOptions(reported.values, reported.forNewModel)
      }
      return reported
    }
    const shownEffort = () =>
      surface.getSnapshot().find((option) => option.id === 'effort')?.kind.currentValue
    return { report, shownEffort }
  }

  it('fills the effort pill without a tracked model and follows changes', () => {
    const { report, shownEffort } = museChip('muse-effort')
    expect(report('low')?.values).toEqual({ effort: 'low' })
    expect(shownEffort()).toBe('low')
    expect(report('low')).toBeNull()
    report('xhigh')
    expect(shownEffort()).toBe('xhigh')
  })

  it('reports a restarted Muse session afresh and ignores unknown effort levels', () => {
    const { report, shownEffort } = museChip('muse-effort-restart')
    report('low')
    expect(report('low', 'muse-session-b')?.values).toEqual({ effort: 'low' })
    expect(report('turbo')).toBeNull()
    expect(shownEffort()).toBe('low')
  })
})

it('keeps an effort the session reports while a chip model pick is still being sent', async () => {
  let sent: (() => void) | undefined
  const { surface, report, shown } = chip('status-report-mid-dispatch', {
    dispatchCommand: () => new Promise<void>((resolve) => (sent = resolve))
  })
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
  const o = claude.models[2].options
  const models = [
    { id: 'opus', label: 'Opus', options: claude.models[1].options },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', options: o },
    { id: 'claude-sonnet-5-5-20260601', label: 'Sonnet 5.5 (20260601)', options: o },
    {
      id: 'provider-a/claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      resolvedModel: 'claude-sonnet-5-5-20260514',
      options: o
    },
    {
      id: 'provider-b/claude-sonnet-5-5',
      label: 'Sonnet 5.5',
      resolvedModel: 'claude-sonnet-5-5',
      options: o
    },
    { id: 'bedrock/sonnet', label: 'Bedrock Sonnet', resolvedModel: arn, options: o },
    { id: arn, label: 'Bedrock ARN', options: o }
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

it('keeps the controls of a chat whose reported route is listed only under a labelled row', async () => {
  const run = 'custom-provider/claude-opus-5-6'
  const listing = CLAUDE_WINDOW_SUFFIX_LISTINGS.find(({ rows }) => rows[0][0] === `${run}[1m]`)!
  const listed = claude.listModels!.parse(
    claudeModelListing(
      listing.models.map((model) => ({
        ...Object(model),
        supportsEffort: true,
        supportedEffortLevels: ['low', 'high']
      }))
    )
  )
  for (const [picked, shownModel] of [
    [undefined, `${run}[1m]`],
    [`${run}[1m]`, `${run}[1m]`],
    ['opus', 'opus'],
    // A chat launched with or switched to the id itself keeps it.
    [run, run]
  ] as const) {
    const { surface, report, shown } = chip(`status-report-labelled-${picked}`, { listed })
    if (picked) {
      surface.fillAppliedSessionOptions({ model: picked })
    }
    report(run, 'high')
    expect([shown('model'), shown('effort')]).toEqual([shownModel, 'high'])
  }
})
