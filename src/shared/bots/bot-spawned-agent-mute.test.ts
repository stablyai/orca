import { describe, expect, it } from 'vitest'
import type { WorkspaceLineage, WorktreeLineage } from '../worktree/lineage-types'
import type { Worktree } from '../worktree/types'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import { resolveWorkspaceLineageParents } from '../worktree/lineage/workspace-lineage-graph'
import { worktreeWorkspaceKey } from '../workspace/identity/workspace-scope'
import {
  agentSessionAttentionNews,
  type AgentSessionAttentionEdge
} from '../agent-session/view/agent-session-attention'
import {
  agreedBotWorkspacePlace,
  botSpawnedChatNews,
  botWorkspacePlace,
  isBotSpawnedAgent,
  isBotSpawnedNewsMuted
} from './bot-spawned-agent-mute'

function row(id: string): Worktree {
  return {
    id,
    instanceId: `${id}#1`,
    repoId: 'repo',
    displayName: id,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    path: `/work/${id}`,
    head: 'abc123',
    branch: id,
    isBare: false,
    isMainWorktree: false
  }
}

function underFolder(
  child: string,
  folderId: string,
  capture: WorkspaceLineage['capture'],
  origin: WorkspaceLineage['origin']
): WorkspaceLineage {
  return {
    childWorkspaceKey: worktreeWorkspaceKey(child),
    childInstanceId: `${child}#1`,
    parentWorkspaceKey: `folder:${folderId}`,
    parentInstanceId: null,
    origin,
    capture,
    createdAt: 1
  }
}

const fromBot = { source: 'orchestration-context', confidence: 'explicit' } as const
const rows = [
  row('folder:bot-home'),
  row('folder:user-folder'),
  row('worker'),
  row('adopted'),
  row('helper'),
  row('user-task'),
  row('plain')
]
const folderRecords: Record<string, WorkspaceLineage> = {
  worker: underFolder('worker', 'bot-home', fromBot, 'orchestration'),
  adopted: underFolder(
    'adopted',
    'bot-home',
    { source: 'bot-hand-over', confidence: 'explicit' },
    'manual'
  ),
  'user-task': underFolder(
    'user-task',
    'user-folder',
    { source: 'manual-action', confidence: 'explicit' },
    'manual'
  )
}
const worktreeLineage: Record<string, WorktreeLineage> = {
  helper: {
    worktreeId: 'helper',
    worktreeInstanceId: 'helper#1',
    parentWorktreeId: 'worker',
    parentWorktreeInstanceId: 'worker#1',
    origin: 'orchestration',
    capture: fromBot,
    createdAt: 1
  }
}
const byIdentity = new Map(rows.map((item) => [getWorktreeHostIdentity(item), item]))
const parents = resolveWorkspaceLineageParents(
  worktreeLineage,
  byIdentity,
  undefined,
  (item) => folderRecords[item.id]
)
const parentIdentityOf = (identity: string): string | undefined => {
  const parent = parents.get(identity)
  return parent ? getWorktreeHostIdentity(parent) : undefined
}
const homes = new Set([getWorktreeHostIdentity(row('folder:bot-home'))])
const placeOf = (id: string) =>
  botWorkspacePlace(getWorktreeHostIdentity(row(id)), parentIdentityOf, homes)

describe('botWorkspacePlace & isBotSpawnedAgent', () => {
  it.each([
    ['folder:bot-home', 'home'],
    ['worker', 'below-home'],
    ['adopted', 'below-home'],
    ['helper', 'below-home'],
    ['folder:user-folder', null],
    ['user-task', null],
    ['plain', null]
  ])('classifies %s as %s', (id, place) => {
    expect(placeOf(id)).toBe(place)
  })

  it('fails open when same-id copies on different hosts disagree', () => {
    const twin = getWorktreeHostIdentity({ ...row('worker'), hostId: 'ssh:other-box' })
    expect(
      agreedBotWorkspacePlace([placeOf('worker'), botWorkspacePlace(twin, parentIdentityOf, homes)])
    ).toBe(null)
    expect(agreedBotWorkspacePlace(['below-home', 'below-home'])).toBe('below-home')
    expect(agreedBotWorkspacePlace([])).toBe(null)
  })

  it('keeps the bot home chats loud while muting workers inside or below a bot home', () => {
    expect(isBotSpawnedAgent('home', () => false)).toBe(false)
    expect(isBotSpawnedAgent('home', () => true)).toBe(true)
    expect(isBotSpawnedAgent('below-home', () => false)).toBe(true)
    expect(isBotSpawnedAgent(null, () => true)).toBe(false)
  })
})

describe('isBotSpawnedNewsMuted', () => {
  const belowHome = () => 'below-home' as const
  const noParent = () => undefined

  it.each([
    ['finished turn', { agentState: 'done' }],
    ['title-only stop or bell', { agentState: undefined }],
    ['Claude question', { agentState: 'waiting', toolName: 'AskUserQuestion' }],
    ['Codex question', { agentState: 'waiting', toolName: 'request_user_input' }],
    ['Codex async question', { agentState: 'waiting', toolName: 'request_user_input_async' }]
  ])('mutes %s for a bot-spawned agent', (_label, news) => {
    expect(isBotSpawnedNewsMuted(news, belowHome, noParent)).toBe(true)
  })

  it.each([
    ['hook permission request', { agentState: 'waiting', toolName: 'Bash' }],
    ['blocked prompt', { agentState: 'blocked' }],
    ['approval title over a question tool', { agentState: 'blocked', toolName: 'AskUserQuestion' }]
  ])('keeps %s loud so blocked agents do not stall', (_label, news) => {
    expect(isBotSpawnedNewsMuted(news, belowHome, noParent)).toBe(false)
  })

  it('keeps bot home own chats loud and mutes dispatched workers inside a bot home', () => {
    expect(isBotSpawnedNewsMuted({ agentState: 'done' }, () => 'home', noParent)).toBe(false)
    expect(
      isBotSpawnedNewsMuted(
        { agentState: 'done' },
        () => 'home',
        () => ({
          dispatchId: 'd1',
          taskId: 't1',
          parentPaneKey: 'chat:bot'
        })
      )
    ).toBe(true)
    expect(isBotSpawnedNewsMuted({ agentState: 'done' }, () => null, noParent)).toBe(false)
  })
})

describe('botSpawnedChatNews', () => {
  const scope = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'worker',
    workspaceKind: 'git-worktree'
  } as const
  const completion = (
    outcome: 'success' | 'failure',
    awaitingUser?: true,
    asksOnlyQuestions?: true
  ): AgentSessionAttentionEdge => ({
    type: 'completion',
    completion: {
      scope,
      sessionId: 's',
      turnId: 't',
      outcome,
      completedAt: 1,
      awaitingUser,
      asksOnlyQuestions
    }
  })
  const prompt = (asksOnlyQuestions?: true): AgentSessionAttentionEdge => ({
    type: 'prompt',
    prompt: { scope, sessionId: 's', promptId: 'p', raisedAt: 1, asksOnlyQuestions }
  })
  const muted = (edge: AgentSessionAttentionEdge): boolean =>
    isBotSpawnedNewsMuted(
      botSpawnedChatNews(edge, agentSessionAttentionNews(edge)!.agentState),
      () => 'below-home',
      () => undefined
    )

  it.each([
    ['finished turn', completion('success'), true],
    ['failed turn without waiting prompt', completion('failure'), true],
    ['failed turn leaving only a question pending', completion('failure', true, true), true],
    ['question-only prompt', prompt(true), true],
    ['prompt that may include an approval (or older host)', prompt(), false],
    ['failed turn leaving an unmarked prompt waiting', completion('failure', true), false],
    ['settled turn leaving an unmarked prompt waiting', completion('success', true), false]
  ])('%s -> muted=%s', (_label, edge, expected) => {
    expect(muted(edge)).toBe(expected)
  })
})
