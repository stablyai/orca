import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../execution-host/execution-host'
import {
  BOT_VIEW_PAYLOAD_VERSION,
  createInitialBotViewPayload,
  parseBotViewTarget,
  parseBotViewWindowPayload
} from './bot-view-window'
import { pruneRestoredWindowClaims } from './window-claim-restore'
import { WINDOW_OWNERSHIP_PAYLOAD_VERSION, workspaceIdentityOf } from './window-claims'

describe('bot-view-window codec and restore invariants', () => {
  it('round-trips a valid multi-group split payload and sanitizes dangling tab references', () => {
    const raw = {
      v: BOT_VIEW_PAYLOAD_VERSION,
      kind: 'bot-view',
      activeBot: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        botId: 'bot-alpha',
        homeWorkspaceKey: 'folder:bot-alpha-home',
        sessionId: 'sess-side-1',
        title: 'Alpha'
      },
      activeWorkspace: {
        hostId: LOCAL_EXECUTION_HOST_ID,
        workspaceKey: 'folder:bot-alpha-home'
      },
      workspaces: {
        'folder:bot-alpha-home': {
          tabs: [
            {
              id: 'agent-session:sess-home',
              worktreeId: 'folder:bot-alpha-home',
              groupId: 'g-1',
              contentType: 'agent-session',
              entityId: 'sess-home',
              label: 'Home',
              executionHostId: LOCAL_EXECUTION_HOST_ID,
              agentSessionAgent: 'claude',
              createdAt: 100
            },
            {
              id: 'agent-session:sess-side-1',
              worktreeId: 'folder:bot-alpha-home',
              groupId: 'g-2',
              contentType: 'agent-session',
              entityId: 'sess-side-1',
              label: 'Side Chat',
              executionHostId: LOCAL_EXECUTION_HOST_ID,
              agentSessionAgent: 'claude',
              createdAt: 200
            },
            {
              // Duplicate tab id must be ignored.
              id: 'agent-session:sess-side-1',
              worktreeId: 'folder:bot-alpha-home',
              groupId: 'g-2',
              contentType: 'agent-session',
              entityId: 'sess-side-1',
              label: 'Duplicate',
              createdAt: 300
            }
          ],
          groups: [
            {
              id: 'g-1',
              tabOrder: ['agent-session:sess-home', 'agent-session:missing'],
              activeTabId: 'agent-session:missing',
              recentTabIds: ['agent-session:sess-home', 'agent-session:missing']
            },
            {
              id: 'g-2',
              tabOrder: ['agent-session:sess-side-1'],
              activeTabId: 'agent-session:sess-side-1',
              recentTabIds: ['agent-session:sess-side-1']
            }
          ],
          activeGroupId: 'g-2',
          layout: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.4,
            first: { type: 'leaf', groupId: 'g-1' },
            second: { type: 'leaf', groupId: 'g-2' }
          }
        }
      }
    }

    const parsed = parseBotViewWindowPayload(raw)
    expect(parsed).toEqual({
      v: 1,
      kind: 'bot-view',
      activeBot: {
        hostId: 'local',
        botId: 'bot-alpha',
        homeWorkspaceKey: 'folder:bot-alpha-home',
        sessionId: 'sess-side-1',
        title: 'Alpha'
      },
      activeWorkspace: {
        hostId: 'local',
        workspaceKey: 'folder:bot-alpha-home'
      },
      workspaces: {
        'folder:bot-alpha-home': {
          tabs: [
            {
              id: 'agent-session:sess-home',
              worktreeId: 'folder:bot-alpha-home',
              groupId: 'g-1',
              contentType: 'agent-session',
              entityId: 'sess-home',
              label: 'Home',
              executionHostId: 'local',
              agentSessionAgent: 'claude',
              createdAt: 100
            },
            {
              id: 'agent-session:sess-side-1',
              worktreeId: 'folder:bot-alpha-home',
              groupId: 'g-2',
              contentType: 'agent-session',
              entityId: 'sess-side-1',
              label: 'Side Chat',
              executionHostId: 'local',
              agentSessionAgent: 'claude',
              createdAt: 200
            }
          ],
          groups: [
            {
              id: 'g-1',
              tabOrder: ['agent-session:sess-home'],
              activeTabId: 'agent-session:sess-home',
              recentTabIds: ['agent-session:sess-home']
            },
            {
              id: 'g-2',
              tabOrder: ['agent-session:sess-side-1'],
              activeTabId: 'agent-session:sess-side-1',
              recentTabIds: ['agent-session:sess-side-1']
            }
          ],
          activeGroupId: 'g-2',
          layout: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.4,
            first: { type: 'leaf', groupId: 'g-1' },
            second: { type: 'leaf', groupId: 'g-2' }
          }
        }
      }
    })
  })

  it('rejects malformed targets and wrong payload kinds or versions', () => {
    expect(
      parseBotViewTarget({ hostId: 'invalid-host', botId: 'b1', homeWorkspaceKey: 'folder:1' })
    ).toBeNull()
    expect(
      parseBotViewTarget({ hostId: 'local', botId: '', homeWorkspaceKey: 'folder:1' })
    ).toBeNull()
    expect(
      parseBotViewWindowPayload({
        v: 2,
        kind: 'bot-view',
        activeBot: null,
        activeWorkspace: null,
        workspaces: {}
      })
    ).toBeNull()
    expect(
      parseBotViewWindowPayload({
        v: 1,
        kind: 'bot',
        activeBot: null,
        activeWorkspace: null,
        workspaces: {}
      })
    ).toBeNull()
  })

  it('keeps bot-view windows out of exclusive claim restore pruning even for the same bot', () => {
    const homeKey = 'folder:bot-home-1'
    const homeIdentity = workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, homeKey)
    const botClaimPayload = {
      v: WINDOW_OWNERSHIP_PAYLOAD_VERSION,
      claims: [
        {
          kind: 'bot' as const,
          hostId: LOCAL_EXECUTION_HOST_ID,
          homeWorkspaceKey: homeKey,
          botId: 'bot-1'
        }
      ],
      view: { activeWorkspace: null, activeRepoId: null }
    }
    const botViewPayload = createInitialBotViewPayload({
      hostId: LOCAL_EXECUTION_HOST_ID,
      botId: 'bot-1',
      homeWorkspaceKey: homeKey,
      title: 'Bot One'
    })

    const result = pruneRestoredWindowClaims(
      [
        { windowKey: 'win-bot-exclusive', kind: 'bot', payload: botClaimPayload },
        { windowKey: 'win-bot-view-1', kind: 'bot-view', payload: botViewPayload },
        { windowKey: 'win-bot-view-2', kind: 'bot-view', payload: botViewPayload }
      ],
      {
        registeredProjects: new Set(),
        existingFolderWorkspaces: new Set([homeIdentity]),
        existingBotIdsByHome: new Map([[homeIdentity, 'bot-1']])
      }
    )

    expect(result.restorable.map((entry) => entry.windowKey)).toEqual(['win-bot-exclusive'])
    expect(result.prunedWindowKeys).toEqual([])
  })
})
