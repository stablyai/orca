// Append-only wire samples for layout.remoteClient.v1 fields: PublishedPane.terminalHandle and layout.reportView viewId/closed/liveViewIds.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  LayoutApplyParams,
  LayoutReportViewParams
} from '../../rpc-contract/workspace-layout/workspace-layout-params'
import { workspaceLayoutFromPublished } from '../published-layout/workspace-layout-from-published'
import { applyWorkspaceLayoutRecordChange } from '../published-layout/workspace-layout-records'
import { readWorkspaceLayoutStreamFrame } from '../published-layout/workspace-layout-stream-frames'
import { checkWireRecording, type WireSampleReaders } from './wire-sample-checks'

const SAMPLES_DIR = join(__dirname, 'remote-client-samples')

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
