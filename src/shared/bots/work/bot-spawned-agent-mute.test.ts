import { describe, expect, it } from 'vitest'
import {
  agentSessionAttentionNews,
  type AgentSessionAttentionEdge
} from '../../agent-session/view/agent-session-attention'
import {
  agreedBotWorkspacePlace,
  botSpawnedChatNews,
  isBotSpawnedAgent,
  isBotSpawnedNewsMuted
} from './bot-spawned-agent-mute'

describe('agreedBotWorkspacePlace & isBotSpawnedAgent', () => {
  it('fails open when same-id copies on different hosts disagree', () => {
    expect(agreedBotWorkspacePlace(['below-home', null])).toBe(null)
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
