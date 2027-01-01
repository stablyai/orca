import { afterEach, expect, it, vi } from 'vitest'
import { partialRuntimeStore } from '../../../src/main/runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../src/main/runtime/orca-runtime'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher'
import { REFERENCE_METHODS } from '../../../src/main/runtime/rpc/methods/reference/reference'
import { STATUS_METHODS } from '../../../src/main/runtime/rpc/methods/host-management/status'
import { FOLDER_WORKSPACE_METHODS } from '../../../src/main/runtime/rpc/methods/workspaces/folder-workspace'
import { WORKTREE_CATALOG_METHODS } from '../../../src/main/runtime/rpc/methods/workspaces/worktree-catalog-methods'
import { WORKTREE_METHODS } from '../../../src/main/runtime/rpc/methods/workspaces/worktree'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import { RuntimeClient } from '../../../src/cli/runtime/client'
import { RuntimeRpcFailureError } from '../../../src/cli/runtime/connection/types'
import { REFERENCE_HANDLERS } from '../../../src/cli/references/reference'

const FOLDER = '/orca-reference-shared-folder/notes'
const FIRST = `notes::${FOLDER}::workspace:11111111-1111-4111-8111-111111111111`
const SECOND = `notes::${FOLDER}::workspace:22222222-2222-4222-8222-222222222222`

function meta(displayName: string): WorktreeMeta {
  return {
    hostId: 'local',
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it("links to the terminal's own workspace when several share its folder", async () => {
  const rows: Record<string, WorktreeMeta> = { [FIRST]: meta('first'), [SECOND]: meta('second') }
  const repo = {
    id: 'notes',
    path: FOLDER,
    displayName: 'notes',
    badgeColor: 'blue',
    addedAt: 1,
    kind: 'folder' as const
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getProjects: () => [],
      getProjectGroups: () => [],
      getRepos: () => [repo],
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getAllWorktreeMeta: () => rows,
      getWorktreeMeta: (id) => rows[id],
      setWorktreeMeta: (target, updates) => {
        const id = typeof target === 'string' ? target : target.id
        return (rows[id] = { ...rows[id], ...updates })
      }
    })
  )
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [
      ...REFERENCE_METHODS,
      ...STATUS_METHODS,
      ...FOLDER_WORKSPACE_METHODS,
      ...WORKTREE_CATALOG_METHODS,
      ...WORKTREE_METHODS
    ]
  })
  const client = new RuntimeClient('/orca-reference-shared-folder/data', 60_000, null, null)
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    const response = await dispatcher.dispatch({ id: method, authToken: '', method, params })
    if (!response.ok) {
      throw new RuntimeRpcFailureError(response)
    }
    return response
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubEnv('ORCA_WORKTREE_ID', SECOND)
  vi.stubEnv('ORCA_WORKSPACE_ID', SECOND)

  await REFERENCE_HANDLERS['reference add']({
    flags: new Map([
      ['worktree', 'current'],
      ['url', 'https://github.com/acme/api/issues/7']
    ]),
    client,
    cwd: FOLDER,
    json: false
  })

  expect(rows[FIRST].linkedItems ?? []).toEqual([])
  expect(rows[SECOND].linkedItems).toMatchObject([{ url: 'https://github.com/acme/api/issues/7' }])
})
