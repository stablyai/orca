import { describe, expect, it } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { applyLayoutCommand } from '../workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import { emptyModel, testContext, WS } from './workspace-layout-command.test-fixture'

describe.skipIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'switch-off parity: openEditorTab group_not_found refusal',
  () => {
    it('refuses a stale groupId with group_not_found even when all existing groups are empty', () => {
      expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
      const base = emptyModel()
      const model: WorkspaceLayoutModel = {
        ...base,
        workspaces: {
          [WS]: {
            worktreeId: WS,
            tabs: [],
            groups: [{ id: 'empty-group-1', tabOrder: [] }]
          }
        }
      }

      const outcome = applyLayoutCommand(
        model,
        {
          type: 'openEditorTab',
          workspace: WS,
          fileId: '/w/a.ts',
          contentType: 'editor',
          groupId: 'stale-group'
        },
        testContext()
      )

      expect(outcome).toEqual({ ok: false, code: 'group_not_found' })
    })
  }
)
