import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { LAYOUT_OWNER_WRITTEN_SESSION_GOLDEN_PATH } from '../../../../src/shared/__fixtures__/layout-owner-written-session-golden-paths'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { loadWorkspaceLayout } from '../../../../src/shared/workspace-layout/persistence/workspace-layout-load'
import { stableJson } from '../../../../src/shared/workspace-layout/persistence/workspace-layout-load-report'
import { saveWorkspaceLayout } from '../../../../src/shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceSessionState } from '../../../../src/shared/workspace-session/workspace-session-state-types'
import {
  importReleaseCheckoutModule,
  materializeReleaseCheckout,
  releaseModuleExport
} from '../release-checkouts/release-checkout'

// Pin the last window-owned desktop release: reverting to it must still load what today's layout saver writes.
const RELEASE_REF = 'v1.4.304'
const SUITE_TIMEOUT_MS = 180_000

type ReleaseSalvageResult =
  | { ok: true; value: WorkspaceSessionState; droppedPaths: string[]; droppedCount: number }
  | { ok: false; error: string }

type ReleaseTopologyStore = {
  getWorkspaceSession(): WorkspaceSessionState
  freezeWritesAsync(): Promise<void>
}

type ParseWorkspaceSessionSalvaging = (raw: unknown) => ReleaseSalvageResult
type EmptyTerminalSessionProfile = () => string
type OpenTopologyStore = (directory: string, seed?: string) => Promise<ReleaseTopologyStore>

let releaseParseSalvaging: ParseWorkspaceSessionSalvaging
let releaseEmptyProfile: EmptyTerminalSessionProfile
let releaseOpenTopologyStore: OpenTopologyStore

const directories: string[] = []

beforeAll(async () => {
  const checkout = await materializeReleaseCheckout(RELEASE_REF)
  const [salvageModule, fixtureModule] = await Promise.all([
    importReleaseCheckoutModule(
      checkout,
      'src/shared/workspace-session/workspace-session-salvage.ts'
    ),
    importReleaseCheckoutModule(
      checkout,
      'src/main/persistence/terminal-topology/testing/terminal-topology-profile-fixture.ts'
    )
  ])
  releaseParseSalvaging = releaseModuleExport<ParseWorkspaceSessionSalvaging>(
    salvageModule,
    'parseWorkspaceSessionSalvaging'
  )
  releaseEmptyProfile = releaseModuleExport<EmptyTerminalSessionProfile>(
    fixtureModule,
    'emptyTerminalSessionProfile'
  )
  releaseOpenTopologyStore = releaseModuleExport<OpenTopologyStore>(
    fixtureModule,
    'openTopologyStore'
  )
}, SUITE_TIMEOUT_MS)

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

async function loadWithReleaseStore(session: WorkspaceSessionState): Promise<{
  salvaged: ReleaseSalvageResult
  loaded: WorkspaceSessionState
}> {
  const copy: WorkspaceSessionState = JSON.parse(JSON.stringify(session))
  const salvaged = releaseParseSalvaging(copy)
  const directory = mkdtempSync(join(tmpdir(), 'orca-release-layout-load-'))
  directories.push(directory)
  const profile = { ...JSON.parse(releaseEmptyProfile()), workspaceSession: copy }
  const store = await releaseOpenTopologyStore(directory, JSON.stringify(profile))
  try {
    return { salvaged, loaded: store.getWorkspaceSession() }
  } finally {
    await store.freezeWritesAsync()
  }
}

describe(`release ${RELEASE_REF} loading sessions written by today's main-owned layout path`, () => {
  it('loads the golden layout-owner-written session fixture through the release Store with zero salvage drops', async () => {
    const golden: WorkspaceSessionState = JSON.parse(
      readFileSync(LAYOUT_OWNER_WRITTEN_SESSION_GOLDEN_PATH, 'utf8')
    )
    const { salvaged, loaded } = await loadWithReleaseStore(golden)

    expect(salvaged.ok).toBe(true)
    if (salvaged.ok) {
      expect(salvaged.droppedPaths).toEqual([])
      expect(salvaged.droppedCount).toBe(0)
    }
    expect(stableJson(loaded)).toBe(stableJson(golden))
  })

  it("loads a live session round-tripped through today's layout loader and saver through the release Store without drops", async () => {
    const golden: WorkspaceSessionState = JSON.parse(
      readFileSync(LAYOUT_OWNER_WRITTEN_SESSION_GOLDEN_PATH, 'utf8')
    )
    let minted = 0
    const loadedLayout = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, golden, {
      mintId: (seed) => `minted-${seed}-${++minted}`,
      mintLeafId: () => `00000000-0000-4000-8000-${String(++minted).padStart(12, '0')}`
    })
    const saved = saveWorkspaceLayout(loadedLayout)

    const { salvaged, loaded } = await loadWithReleaseStore(saved)

    expect(salvaged.ok).toBe(true)
    if (salvaged.ok) {
      expect(salvaged.droppedPaths).toEqual([])
      expect(salvaged.droppedCount).toBe(0)
    }
    expect(stableJson(loaded)).toBe(stableJson(saved))
  })
})
