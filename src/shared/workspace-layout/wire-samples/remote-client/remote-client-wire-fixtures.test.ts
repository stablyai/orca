import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import {
  LayoutApplyParams,
  LayoutReportViewParams
} from '../../../rpc-contract/workspace-layout/workspace-layout-params'
import { workspaceLayoutFromPublished } from '../../published-layout/workspace-layout-from-published'
import type { PublishedWorkspaceLayout } from '../../published-layout/workspace-layout-published'
import { applyWorkspaceLayoutRecordChange } from '../../published-layout/workspace-layout-records'
import { readWorkspaceLayoutStreamFrame } from '../../published-layout/workspace-layout-stream-frames'
import { checkWireRecording, type WireSampleReaders } from '../wire-sample-checks'

type SubscribeFixture = {
  capability: string
  workspaceKey: string
  frames: Record<string, unknown>[]
}

type RpcSample = {
  method: string
  params: Record<string, unknown>
}

type VersionedFixture = {
  name: string
  subscribe: SubscribeFixture
  apply: RpcSample[]
  reportView: RpcSample[]
}

const FIXTURES_DIR = __dirname

/** All versioned subdirectories (`v0-*`, `v1-*`, ...); append-only. */
function loadFixtures(): VersionedFixture[] {
  return readdirSync(FIXTURES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^v\d+-/.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const read = <T>(file: string): T =>
        JSON.parse(readFileSync(join(FIXTURES_DIR, name, file), 'utf8'))
      return {
        name,
        subscribe: read<SubscribeFixture>('layout-subscribe.json'),
        apply: read<RpcSample[]>('layout-apply.json'),
        reportView: read<RpcSample[]>('layout-report-view.json')
      }
    })
}

const fixtures = loadFixtures()

function readStringField(
  value: unknown,
  key: 'type' | 'terminalHandle' | 'viewId'
): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  if (key === 'type' && 'type' in value && typeof value.type === 'string') {
    return value.type
  }
  if (
    key === 'terminalHandle' &&
    'terminalHandle' in value &&
    typeof value.terminalHandle === 'string'
  ) {
    return value.terminalHandle
  }
  if (key === 'viewId' && 'viewId' in value && typeof value.viewId === 'string') {
    return value.viewId
  }
  return undefined
}

function foldStream(
  frames: readonly Record<string, unknown>[],
  workspaceKey: string
): (PublishedWorkspaceLayout | undefined)[] {
  let held: PublishedWorkspaceLayout | undefined
  const states: (PublishedWorkspaceLayout | undefined)[] = []
  for (const raw of frames) {
    const frame = readWorkspaceLayoutStreamFrame(JSON.parse(JSON.stringify(raw)))
    expect(frame, `failed to read frame ${JSON.stringify(raw.type)}`).not.toBeNull()
    if (frame?.type === 'snapshot') {
      held = frame.workspaces.find((entry) => entry.key === workspaceKey)?.layout
    } else if (frame?.type === 'records') {
      for (const change of frame.workspaces) {
        if (change.key === workspaceKey) {
          held = applyWorkspaceLayoutRecordChange(
            held ? JSON.parse(JSON.stringify(held)) : undefined,
            JSON.parse(JSON.stringify(change))
          )
        }
      }
    } else if (frame?.type === 'removed' && frame.key === workspaceKey) {
      held = undefined
    }
    states.push(held ? JSON.parse(JSON.stringify(held)) : undefined)
  }
  return states
}

describe('append-only remote-client layout wire fixtures', () => {
  describe.each(fixtures)('$name', (fixture) => {
    it('parses every layout.subscribe frame and folds into valid layouts', () => {
      const states = foldStream(fixture.subscribe.frames, fixture.subscribe.workspaceKey)
      // Snapshot populates the workspace; later removal clears it.
      expect(states[0]).toBeDefined()
      expect(states.at(-1)).toBeUndefined()
      for (const layout of states) {
        if (layout) {
          expect(workspaceLayoutFromPublished(layout).worktreeId).toBe(
            fixture.subscribe.workspaceKey
          )
        }
      }
    })

    it('parses every layout.apply command with LayoutApplyParams', () => {
      for (const sample of fixture.apply) {
        const parsed = LayoutApplyParams.safeParse(sample.params)
        expect(
          parsed.success,
          `layout.apply ${JSON.stringify(sample.params)} failed: ${parsed.success ? '' : parsed.error.message}`
        ).toBe(true)
      }
    })
  })

  describe('v1-remote-client specific wire contracts', () => {
    const v1 = fixtures.find((entry) => entry.name === 'v1-remote-client')!

    it('preserves PublishedPane.terminalHandle across snapshot and records binding updates', () => {
      const states = foldStream(v1.subscribe.frames, v1.subscribe.workspaceKey)
      const panesOf = (layout: PublishedWorkspaceLayout | undefined) =>
        (layout?.tabs ?? []).flatMap((tab) =>
          (tab.terminal?.panes ?? []).map((pane) => [
            pane.leafId,
            readStringField(pane, 'terminalHandle') ?? null
          ])
        )
      expect(Object.fromEntries(panesOf(states[0]))).toEqual({
        '00000000-0000-4000-8000-0000000000b1': 'term_handle_v1_1',
        '00000000-0000-4000-8000-0000000000b2': 'term_handle_v1_2',
        '00000000-0000-4000-8000-0000000000b3': null
      })
      // Frame 1 wakes pane b3 and delivers its attachable terminalHandle in bindings.set.
      expect(Object.fromEntries(panesOf(states[1]))).toEqual({
        '00000000-0000-4000-8000-0000000000b1': 'term_handle_v1_1',
        '00000000-0000-4000-8000-0000000000b2': 'term_handle_v1_2',
        '00000000-0000-4000-8000-0000000000b3': 'term_handle_v1_3'
      })
    })
  })
})

const SAMPLES_DIR = join(__dirname, '..', 'remote-client-samples')

const RemoteClientSampleSchema = z.object({
  workspace: z.string(),
  'layout-frames': z.array(z.looseObject({ type: z.string() })),
  'layout-reads': z.array(z.object({ layout: z.unknown(), workspace: z.unknown() }).nullable()),
  'layout-report-view': z.array(z.unknown())
})

const todaysReaders: WireSampleReaders = {
  parseApplyParams: (params) => LayoutApplyParams.safeParse(params).success,
  readFrame: readWorkspaceLayoutStreamFrame,
  applyRecordChange: (before, change) =>
    applyWorkspaceLayoutRecordChange(
      JSON.parse(JSON.stringify(before ?? null)) ?? undefined,
      JSON.parse(JSON.stringify(change))
    ),
  toWorkspace: (layout) => workspaceLayoutFromPublished(JSON.parse(JSON.stringify(layout)))
}

const samples = readdirSync(SAMPLES_DIR)
  .filter((name) => name.endsWith('.json'))
  .map((name) => ({
    name,
    sample: RemoteClientSampleSchema.parse(
      JSON.parse(readFileSync(join(SAMPLES_DIR, name), 'utf8'))
    )
  }))

describe.each(samples)('remote-client wire sample $name', ({ sample }) => {
  it('folds remote frames carrying terminalHandle and status through today’s readers', () => {
    expect(
      checkWireRecording(
        todaysReaders,
        {
          'layout-apply': [],
          'layout-frames': sample['layout-frames'],
          'layout-reads': sample['layout-reads']
        },
        sample.workspace
      )
    ).toEqual([])
  })

  it('parses every recorded layout.reportView payload (legacy, viewId, liveViewIds, closed)', () => {
    for (const payload of sample['layout-report-view']) {
      expect(LayoutReportViewParams.safeParse(payload).success).toBe(true)
    }
  })
})
