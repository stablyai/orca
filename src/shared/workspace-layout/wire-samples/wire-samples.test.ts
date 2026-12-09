import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { LayoutApplyParams } from '../../rpc-contract/workspace-layout/workspace-layout-params'
import { applyWorkspaceLayoutRecordChange } from '../published-layout/workspace-layout-records'
import { readWorkspaceLayoutStreamFrame } from '../published-layout/workspace-layout-stream-frames'
import { workspaceLayoutFromPublished } from '../published-layout/workspace-layout-from-published'
import {
  checkWireRecording,
  firstJsonDifference,
  type WireSampleReaders,
  type WireSampleRecording
} from './wire-sample-checks'
import { recordWireScenario, WIRE_SAMPLE_WORKSPACE } from './wire-sample-scenario.test-fixture'

vi.mock('../layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

// Append-only: when today's samples change, record a new directory; never edit a recorded one (README.md).
const RECORDING = 'after-v1.4.281'
const SAMPLES_DIR = join(__dirname, 'samples')
const KINDS = ['layout-apply', 'layout-frames', 'layout-reads', 'session-tabs'] as const

type Recording = WireSampleRecording & { 'session-tabs': { tabGroups?: { id: string }[] }[] }

const todaysReaders: WireSampleReaders = {
  parseApplyParams: (params) => LayoutApplyParams.safeParse(params).success,
  readFrame: readWorkspaceLayoutStreamFrame,
  applyRecordChange: (before, change) =>
    // The check folds whatever the reader accepted; this reader throws on shapes it cannot apply.
    applyWorkspaceLayoutRecordChange(
      JSON.parse(JSON.stringify(before ?? null)) ?? undefined,
      JSON.parse(JSON.stringify(change))
    ),
  toWorkspace: (layout) => workspaceLayoutFromPublished(JSON.parse(JSON.stringify(layout)))
}

function live(): Recording {
  return JSON.parse(JSON.stringify(recordWireScenario()))
}

function recordings(): { name: string; samples: Recording }[] {
  return readdirSync(SAMPLES_DIR).map((name) => {
    const read = (kind: (typeof KINDS)[number]) =>
      JSON.parse(readFileSync(join(SAMPLES_DIR, name, `${kind}.json`), 'utf8'))
    return {
      name,
      samples: {
        'layout-apply': read('layout-apply'),
        'layout-frames': read('layout-frames'),
        'layout-reads': read('layout-reads'),
        'session-tabs': read('session-tabs')
      }
    }
  })
}

/** Main mints group ids its own way per path; clients only echo them, so compare by position. */
function withPlacedGroupIds(recording: Recording): Recording {
  let json = JSON.stringify(recording)
  recording['session-tabs'][0]?.tabGroups?.forEach((group, index) => {
    json = json.replaceAll(JSON.stringify(group.id), JSON.stringify(`group-${index}`))
  })
  return JSON.parse(json)
}

// ORCA_RECORD_WIRE_SAMPLES=1 writes RECORDING; it refuses to touch a directory that exists.
if (process.env.ORCA_RECORD_WIRE_SAMPLES === '1') {
  const dir = join(SAMPLES_DIR, RECORDING)
  mkdirSync(dir, { recursive: false })
  const samples = live()
  for (const kind of KINDS) {
    writeFileSync(join(dir, `${kind}.json`), `${JSON.stringify(samples[kind], null, 2)}\n`)
  }
}

describe("today's live wire samples", () => {
  it(`match the latest recording (${RECORDING}); a changed wire needs a new recording`, () => {
    const latest = recordings().find(({ name }) => name === RECORDING)
    expect(latest, `samples/${RECORDING} is missing`).toBeDefined()
    expect(
      firstJsonDifference(withPlacedGroupIds(live()), withPlacedGroupIds(latest!.samples))
    ).toBe(null)
  })

  it("read with today's readers", () => {
    expect(checkWireRecording(todaysReaders, live(), WIRE_SAMPLE_WORKSPACE)).toEqual([])
  })

  it('diff every record kind both ways', () => {
    const changes = live()['layout-frames'].flatMap((frame) =>
      frame.type === 'records' && 'workspaces' in frame && Array.isArray(frame.workspaces)
        ? frame.workspaces
        : []
    )
    for (const kind of ['tabs', 'paneTrees', 'bindings', 'editorFiles', 'browserTabs']) {
      for (const side of ['set', 'removed']) {
        expect(
          changes.some((change) => change?.[kind]?.[side]?.length > 0),
          `${kind}.${side}`
        ).toBe(true)
      }
    }
  })
})

describe.each(recordings())('recorded wire samples $name', ({ samples }) => {
  it("read with today's readers", () => {
    expect(checkWireRecording(todaysReaders, samples, WIRE_SAMPLE_WORKSPACE)).toEqual([])
  })

  // Old phones and desktops read session.tabs: today's rows must still carry every recorded field.
  it("today's session.tabs rows keep every recorded field", () => {
    expect(withPlacedGroupIds(live())).toMatchObject({
      'session-tabs': withPlacedGroupIds(samples)['session-tabs']
    })
  })
})
