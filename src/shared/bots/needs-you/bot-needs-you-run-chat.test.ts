import { describe, expect, it } from 'vitest'
import type { AgentStatusState } from '../../agent-status/contracts/agent-status-types'
import type { Automation } from '../../automations/automation-definition'
import type { AutomationRun } from '../../automations/history/automation-run'
import type { ExternalConversationLink } from '../../connectors/external-conversation-link'
import { folderWorkspaceKey } from '../../workspace/identity/workspace-scope'
import { buildBotActivity, type BotActivityStatus } from '../work/bot-activity-model'
import type { BotChatTreeChat } from '../bot-chat-tree'
import { botNow, botWaitingChats } from '../bot-now'
import { makeTestBot } from '../bot.test-fixture'

const bot = makeTestBot({ chatSessionId: 'home-chat' })
const sweep: Automation = {
  id: 'sweep',
  name: 'Hourly sweep',
  prompt: 'Sweep the inbox',
  precheck: null,
  agentId: 'claude',
  projectId: 'repo-1',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'new_per_run',
  workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
  baseBranch: null,
  reuseSession: false,
  timezone: 'UTC',
  rrule: 'FREQ=HOURLY',
  dtstart: 1,
  enabled: true,
  nextRunAt: 2,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt: 1,
  updatedAt: 1
}
const waiting: BotActivityStatus = { state: 'waiting', prompt: 'mail', stateStartedAt: 50 }

function sweepRun(overrides: Partial<AutomationRun>): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'sweep',
    title: 'Hourly sweep #1',
    scheduledFor: 10,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: null,
    sessionKind: 'chat',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 10,
    dispatchedAt: 10,
    createdAt: 10,
    ...overrides
  }
}

function chatRun(chatSessionId: string, status: AutomationRun['status'] = 'completed') {
  return sweepRun({ chatSessionId, status })
}

/** A chat as the host's chat tree lists it, waiting on the owner. */
function askingChat(chatId: string, origin: BotChatTreeChat['origin']): BotChatTreeChat {
  return {
    chatId,
    title: origin === 'automation' ? sweep.name : chatId,
    origin,
    live: 'needs-you',
    lastActiveAt: 50,
    unread: false,
    closed: false,
    running: [],
    runningTotal: 0,
    finished: [],
    finishedTotal: 0,
    failedTotal: 0
  }
}

function threadLink(
  sessionId: string,
  source: ExternalConversationLink['source']
): ExternalConversationLink {
  return {
    source,
    externalId: 'C1:1.0',
    sessionId,
    agent: 'claude',
    paneKey: `${sessionId}-pane`,
    title: 'Deploy question',
    createdAt: 5
  }
}

/** What Needs you lists while `chat` waits on the owner, read as the desktop panel reads it. */
function needsYouFor({
  run,
  chat,
  chatState = null,
  links = []
}: {
  run: AutomationRun
  chat: BotChatTreeChat
  chatState?: AgentStatusState | null
  links?: ExternalConversationLink[]
}) {
  const activity = buildBotActivity({
    bot,
    sessions: [],
    links,
    workers: [],
    automations: [sweep],
    runs: [run],
    sessionStatus: (sessionId) =>
      sessionId === chat.chatId || sessionId === chat.liveSessionId ? waiting : null
  })
  return botNow({ activity, chatState, waitingChats: botWaitingChats([chat]) })
}

describe("a run's chat that waits on the owner", () => {
  it("is one Needs you row named for the finished run's new chat", () => {
    const now = needsYouFor({
      run: chatRun('run-chat'),
      chat: askingChat('run-chat', 'automation')
    })

    expect(now.needsYou).toBe(1)
    expect(now.needs).toEqual([
      { kind: 'side-chat', key: 'side-chat:run-chat', sessionId: 'run-chat', title: 'Hourly sweep' }
    ])
  })

  it.each(['automation', 'side'] as const)(
    'is one row while its run in a %s chat still runs, not its run row and its chat both',
    (origin) => {
      const now = needsYouFor({
        run: chatRun('run-chat', 'dispatched'),
        chat: askingChat('run-chat', origin)
      })

      expect(now.needsYou).toBe(1)
      expect(now.needs).toMatchObject([{ kind: 'session', row: { kind: 'run', runId: 'run-1' } }])
    }
  )

  it('is one row named for a side chat a finished run ran in', () => {
    const now = needsYouFor({ run: chatRun('side-chat'), chat: askingChat('side-chat', 'side') })

    expect(now.needsYou).toBe(1)
    expect(now.needs).toMatchObject([{ kind: 'side-chat', title: 'side-chat' }])
  })

  it('is one row when a /clear moved its chat past the session the run names', () => {
    const now = needsYouFor({
      run: chatRun('run-chat-next', 'dispatched'),
      chat: { ...askingChat('run-chat', 'automation'), liveSessionId: 'run-chat-next' }
    })

    expect(now.needsYou).toBe(1)
    expect(now.needs).toMatchObject([{ kind: 'session', row: { kind: 'run' } }])
  })

  it('is the Home chat need alone when the run ran in the Home chat', () => {
    const now = needsYouFor({
      run: chatRun('home-chat'),
      chat: askingChat('home-chat', 'home'),
      chatState: 'waiting'
    })

    expect(now.needsYou).toBe(1)
    expect(now.needs).toEqual([{ kind: 'chat', key: 'chat' }])
  })

  it('is the thread row alone when the run ran in a linked thread', () => {
    const now = needsYouFor({
      run: chatRun('thread-chat'),
      chat: askingChat('thread-chat', 'slack'),
      links: [threadLink('thread-chat', 'slack')]
    })

    expect(now.needsYou).toBe(1)
    expect(now.needs).toMatchObject([{ kind: 'session', row: { kind: 'thread' } }])
  })

  it('is the thread row alone for a Discord thread, which the tree lists as a side chat', () => {
    const now = needsYouFor({
      run: chatRun('discord-chat'),
      chat: askingChat('discord-chat', 'side'),
      links: [threadLink('discord-chat', 'discord')]
    })

    expect(now.needsYou).toBe(1)
    expect(now.needs).toMatchObject([{ kind: 'session', row: { kind: 'thread' } }])
  })

  it('is not listed for a terminal run, which has no session to open', () => {
    const now = needsYouFor({
      run: sweepRun({ sessionKind: 'terminal', status: 'dispatched', terminalPaneKey: 'run-pane' }),
      chat: {
        ...askingChat('run:run-1', 'automation'),
        run: { automationId: 'sweep', runId: 'run-1', paneKey: 'run-pane' }
      }
    })

    expect(now.needs).toEqual([])
  })
})
