import { describe, expect, it } from 'vitest'
import type { Bot } from '../../bot-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../execution-host/execution-host'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../workspace/identity/workspace-scope'
import { teammateViewHostId } from '../../workspace/identity/teammate-view-owner-name'
import type { Tab } from '../../workspace-layout/tab-groups/tab-types'
import { isBotHomeTab, isBotSideChatTab, isHostedBotChatTab } from '../bot-home-tab'
import {
  resolveWorkspaceAgent,
  workspaceHomeSessionId,
  workspaceMayHaveAgent
} from './workspace-agent-resolution'

const FOLDER_ID = 'home-1'
const HOME = folderWorkspaceKey(FOLDER_ID)
const AGENT_ID = 'agent-1'
const MATE_ACCOUNT_ID = 'acct-mate'
const VIEW = personWorkspaceKey({
  folderWorkspaceId: FOLDER_ID,
  botId: AGENT_ID,
  accountId: MATE_ACCOUNT_ID
})
const OWNER_HOME_SESSION = 'owner-home-session'
const MATE_HOME_SESSION = 'mate-home-session'

function makeAgent(overrides: Partial<Bot> = {}): Bot {
  return {
    id: AGENT_ID,
    name: 'Atlas',
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder: 'atlas',
    folderWorkspaceId: FOLDER_ID,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    shares: [
      {
        kind: 'account',
        shareId: 'share-1',
        accountId: MATE_ACCOUNT_ID,
        name: 'Maya',
        email: 'maya@example.com',
        addedAt: 1,
        homeSessionId: MATE_HOME_SESSION
      }
    ],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: OWNER_HOME_SESSION,
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

function makeChatTab(worktreeId: string, sessionId: string, overrides: Partial<Tab> = {}): Tab {
  return {
    id: `structured-agent-session-${sessionId}`,
    entityId: sessionId,
    groupId: `group-${worktreeId}`,
    worktreeId,
    contentType: 'agent-session',
    label: sessionId,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    agentSessionAgent: 'claude',
    ...overrides
  }
}

describe('shared workspace-agent resolver', () => {
  it('resolves teammate Home in K and owner Home outside K through one resolver', () => {
    const ownerAgent = makeAgent()
    const own = resolveWorkspaceAgent([ownerAgent], HOME)
    expect(own?.agent).toBe(ownerAgent)
    expect(own?.workspaceId).toBe(HOME)
    expect(own?.homeSessionId).toBe(OWNER_HOME_SESSION)
    expect(own?.isOwnWorkspace).toBe(true)

    const viewed = resolveWorkspaceAgent([ownerAgent], VIEW)
    expect(viewed?.workspaceId).toBe(VIEW)
    expect(viewed?.homeSessionId).toBe(MATE_HOME_SESSION)
    expect(viewed?.agent.chatSessionId).toBe(MATE_HOME_SESSION)
    expect(viewed?.isOwnWorkspace).toBe(false)

    // Repeat lookup against the same snapshot returns a referentially stable projection.
    expect(resolveWorkspaceAgent([ownerAgent], VIEW)?.agent.chatSessionId).toBe(MATE_HOME_SESSION)
    expect(workspaceMayHaveAgent(HOME)).toBe(true)
    expect(workspaceMayHaveAgent(VIEW)).toBe(true)
    expect(workspaceMayHaveAgent('wt-regular')).toBe(false)

    // Tabs stamped with the teammate view's execution host still resolve to K's Home.
    const viewHostId = toRuntimeExecutionHostId(`teammate-view:${VIEW}`)
    const viewHostedHome = makeChatTab(VIEW, MATE_HOME_SESSION, { executionHostId: viewHostId })
    const otherViewHostId = toRuntimeExecutionHostId('teammate-view:person:other:other:other')
    expect(resolveWorkspaceAgent([ownerAgent], VIEW, viewHostId)?.homeSessionId).toBe(
      MATE_HOME_SESSION
    )
    expect(resolveWorkspaceAgent([ownerAgent], VIEW, otherViewHostId)).toBeNull()
    expect(isBotHomeTab(viewHostedHome, ownerAgent)).toBe(true)
    expect(isHostedBotChatTab(viewHostedHome, ownerAgent)).toBe(true)
    expect(isBotSideChatTab(viewHostedHome, ownerAgent)).toBe(false)
    expect(
      isBotSideChatTab(makeChatTab(VIEW, 'mate-side', { executionHostId: viewHostId }), ownerAgent)
    ).toBe(true)
  })

  it('never falls back to owner Home in K for legacy records where shares is undefined or lacks homeSessionId', () => {
    const legacyWithoutShares = makeAgent({ shares: undefined })
    const legacyShareWithoutHome = makeAgent({
      id: 'agent-legacy-share',
      folderWorkspaceId: 'home-legacy',
      chatSessionId: 'owner-legacy-home',
      shares: [
        {
          kind: 'account',
          shareId: 'share-legacy',
          accountId: MATE_ACCOUNT_ID,
          name: 'Maya',
          email: 'maya@example.com',
          addedAt: 1
        }
      ]
    })

    // Old saved tab in owner's Home missing `executionHostId` still loads normally.
    const oldSavedHomeTab: Tab = {
      id: `structured-agent-session-${OWNER_HOME_SESSION}`,
      entityId: OWNER_HOME_SESSION,
      groupId: 'g-old',
      worktreeId: HOME,
      contentType: 'agent-session',
      label: 'Home',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    expect(isBotHomeTab(oldSavedHomeTab, legacyWithoutShares)).toBe(true)

    // Legacy agent with `shares === undefined` must NEVER resolve to owner's chatSessionId inside K.
    const ownerHomeInView = makeChatTab(VIEW, OWNER_HOME_SESSION)
    expect(workspaceHomeSessionId(legacyWithoutShares, VIEW)).toBeNull()
    expect(isBotHomeTab(ownerHomeInView, legacyWithoutShares)).toBe(false)
    expect(isBotSideChatTab(ownerHomeInView, legacyWithoutShares)).toBe(false)
    expect(resolveWorkspaceAgent([legacyWithoutShares], VIEW)?.homeSessionId).toBeNull()

    // A legacy share without `homeSessionId` also resolves to null inside K.
    const legacyView = personWorkspaceKey({
      folderWorkspaceId: 'home-legacy',
      botId: 'agent-legacy-share',
      accountId: MATE_ACCOUNT_ID
    })
    expect(workspaceHomeSessionId(legacyShareWithoutHome, legacyView)).toBeNull()
    expect(resolveWorkspaceAgent([legacyShareWithoutHome], legacyView)?.homeSessionId).toBeNull()
    expect(isBotHomeTab(makeChatTab(legacyView, 'owner-legacy-home'), legacyShareWithoutHome)).toBe(
      false
    )
  })
})

it('finds a shared agent and the viewed teammate’s Home on a teammate’s computer, the agent on its host', () => {
  const SHARED = toRuntimeExecutionHostId('shared-atlas')
  // Another teammate's copy of the agent: no share list, its people as the host named them.
  const listed = makeAgent({
    shares: undefined,
    chatSessionId: 'other-home-session',
    shareViewer: {
      accountId: 'acct-other',
      ownerName: 'Sam',
      teammates: [
        { accountId: MATE_ACCOUNT_ID, name: 'Maya', joined: true, homeSessionId: MATE_HOME_SESSION }
      ]
    }
  })
  // Stamped with the host it lists from, as the catalog stamps each host's answer.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a catalog entry's host is any execution host; the record type names only local.
  const copy = { ...listed, hostId: SHARED } as unknown as Bot
  const onView = teammateViewHostId(VIEW)
  const resolved = resolveWorkspaceAgent([copy], VIEW, onView)
  expect(resolved?.catalogHostId).toBe(SHARED)
  expect(resolved?.homeSessionId).toBe(MATE_HOME_SESSION)
  expect(
    isHostedBotChatTab(makeChatTab(VIEW, MATE_HOME_SESSION, { executionHostId: onView }), copy)
  ).toBe(true)
})

it('finds the owner’s Home in his workspace on a teammate’s computer, as their host named it', () => {
  const SHARED = toRuntimeExecutionHostId('shared-atlas')
  const listed = makeAgent({
    shares: undefined,
    chatSessionId: 'other-home-session',
    shareViewer: {
      accountId: 'acct-other',
      ownerName: 'Sam',
      ownerHomeSessionId: 'owner-home-session',
      teammates: []
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a catalog entry's host is any execution host; the record type names only local.
  const copy = { ...listed, hostId: SHARED } as unknown as Bot
  const owners = personWorkspaceKey({
    folderWorkspaceId: copy.folderWorkspaceId,
    botId: copy.id,
    accountId: OWNER_VIEW_ACCOUNT
  })
  const onView = teammateViewHostId(owners)
  expect(resolveWorkspaceAgent([copy], owners, onView)?.homeSessionId).toBe('owner-home-session')
  expect(
    isHostedBotChatTab(makeChatTab(owners, 'owner-home-session', { executionHostId: onView }), copy)
  ).toBe(true)
})
