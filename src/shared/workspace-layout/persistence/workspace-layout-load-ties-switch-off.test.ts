import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../orca-profiles/constants'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { cachedSessionRefsForSession, tieWorkspaces } from './workspace-layout-load-ties'

const WS_A = 'repo-a::/tmp/ws-a'
const WS_B = 'repo-b::/tmp/ws-b'
const LEAF_A = '11111111-1111-4111-8111-111111111111'
const LEAF_B = '22222222-2222-4222-8222-222222222222'

function makeSession(): WorkspaceSessionState {
  const base = getDefaultWorkspaceSession()
  return {
    ...base,
    tabsByWorktree: {
      [WS_A]: [
        {
          id: 'tab-a',
          worktreeId: WS_A,
          title: 'a',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1,
          ptyId: null
        }
      ],
      [WS_B]: [
        {
          id: 'tab-b',
          worktreeId: WS_B,
          title: 'b',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 2,
          ptyId: null
        }
      ]
    },
    terminalLayoutsByTabId: {
      'tab-a': {
        root: { type: 'leaf', leafId: LEAF_A },
        activeLeafId: LEAF_A,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_A]: 'pty-a' }
      },
      'tab-b': {
        root: { type: 'leaf', leafId: LEAF_B },
        activeLeafId: LEAF_B,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF_B]: 'pty-b' }
      }
    }
  }
}

describe.skipIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'switch-off parity: pane-admission session-refs stay uncached',
  () => {
    it('recomputes fresh refs on every tieWorkspaces call instead of reusing a module cache', () => {
      expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
      const session = makeSession()

      const first = tieWorkspaces([session], [WS_A], [], LOCAL_EXECUTION_HOST_ID)
      expect(first).not.toBeNull()
      expect([...first!.tied]).toEqual([WS_A])

      // Mutate a sub-object in place: any module-level session/WeakMap cache would miss this tie.
      session.terminalLayoutsByTabId['tab-a']!.ptyIdsByLeafId![LEAF_A] = 'pty-b'
      session.tabsByWorktree[WS_A]!.push({
        id: 'tab-b',
        worktreeId: WS_B,
        title: 'b-shared',
        customTitle: null,
        color: null,
        sortOrder: 1,
        createdAt: 3,
        ptyId: null
      })

      const second = tieWorkspaces([session], [WS_A], [], LOCAL_EXECUTION_HOST_ID)
      expect(second).not.toBeNull()
      expect(second!.refs).not.toBe(first!.refs)
      expect(second!.tied.has(WS_B)).toBe(true)

      const third = cachedSessionRefsForSession(session, LOCAL_EXECUTION_HOST_ID)
      expect(third).not.toBeNull()
      expect(third!.refs).not.toBe(second!.refs)
    })
  }
)
