import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { LAYOUT_OWNER_WRITTEN_SESSION_GOLDEN_PATH } from '../../../../src/shared/__fixtures__/layout-owner-written-session-golden-paths'
import { getDefaultWorkspaceSession } from '../../../../src/shared/orca-profiles/constants'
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

type ParseWorkspaceSessionSalvaging = (raw: unknown) => ReleaseSalvageResult
type NormalizeLoadedLocalSession = (
  parsed: { workspaceSession?: WorkspaceSessionState },
  defaults: { workspaceSession: WorkspaceSessionState },
  markNeedsSave: () => void
) => WorkspaceSessionState

let releaseParseSalvaging: ParseWorkspaceSessionSalvaging
let releaseNormalizeLocalSession: NormalizeLoadedLocalSession

beforeAll(async () => {
  const checkout = await materializeReleaseCheckout(RELEASE_REF)
  const [salvageModule, collectionsModule] = await Promise.all([
    importReleaseCheckoutModule(
      checkout,
      'src/shared/workspace-session/workspace-session-salvage.ts'
    ),
    importReleaseCheckoutModule(
      checkout,
      'src/main/persistence/loading-store/profile-loading/normalize-loaded-state-collections.ts'
    )
  ])
  releaseParseSalvaging = releaseModuleExport<ParseWorkspaceSessionSalvaging>(
    salvageModule,
    'parseWorkspaceSessionSalvaging'
  )
  releaseNormalizeLocalSession = releaseModuleExport<NormalizeLoadedLocalSession>(
    collectionsModule,
    'normalizeLoadedLocalSession'
  )
}, SUITE_TIMEOUT_MS)

function loadWithRelease(session: WorkspaceSessionState): {
  salvaged: ReleaseSalvageResult
  loaded: WorkspaceSessionState
  needsSave: boolean
} {
  const copy: WorkspaceSessionState = JSON.parse(JSON.stringify(session))
  const salvaged = releaseParseSalvaging(copy)
  let needsSave = false
  const loaded = releaseNormalizeLocalSession(
    { workspaceSession: copy },
    { workspaceSession: getDefaultWorkspaceSession() },
    () => {
      needsSave = true
    }
  )
  return { salvaged, loaded, needsSave }
}

describe(`release ${RELEASE_REF} loading sessions written by today's main-owned layout path`, () => {
  it('loads the golden layout-owner-written session fixture with zero salvage drops', () => {
    const golden: WorkspaceSessionState = JSON.parse(
      readFileSync(LAYOUT_OWNER_WRITTEN_SESSION_GOLDEN_PATH, 'utf8')
    )
    const { salvaged, loaded, needsSave } = loadWithRelease(golden)

    expect(salvaged.ok).toBe(true)
    if (salvaged.ok) {
      expect(salvaged.droppedPaths).toEqual([])
      expect(salvaged.droppedCount).toBe(0)
    }
    expect(needsSave).toBe(false)
    expect(stableJson(loaded)).toBe(stableJson(golden))
  })

  it("loads a live session round-tripped through today's layout loader and saver without drops", () => {
    const golden: WorkspaceSessionState = JSON.parse(
      readFileSync(LAYOUT_OWNER_WRITTEN_SESSION_GOLDEN_PATH, 'utf8')
    )
    let minted = 0
    const loadedLayout = loadWorkspaceLayout(LOCAL_EXECUTION_HOST_ID, golden, {
      mintId: (seed) => `minted-${seed}-${++minted}`,
      mintLeafId: () => `00000000-0000-4000-8000-${String(++minted).padStart(12, '0')}`
    })
    const saved = saveWorkspaceLayout(loadedLayout)

    const { salvaged, loaded, needsSave } = loadWithRelease(saved)

    expect(salvaged.ok).toBe(true)
    if (salvaged.ok) {
      expect(salvaged.droppedPaths).toEqual([])
      expect(salvaged.droppedCount).toBe(0)
    }
    expect(needsSave).toBe(false)
    expect(stableJson(loaded)).toBe(stableJson(saved))
  })
})
