import { toast } from 'sonner'
import { launchAgentInNewTabWithOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab'
import { settleAgentTabLaunch } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useAppStore } from '@/store/index'
import { createStructuredAgentSessionOperationId } from '../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import type { RpcResultByMethod } from '../../../../src/shared/rpc-contract/rpc-result-by-method'
import type { LabAgentId, LabCommand, LabSendRequest } from '../scenarios/lab-contract'
import { LAB_SCENARIOS } from '../scenarios/lab-scenarios'
import type { LabAction, LabScenario } from '../scenarios/lab-script'
import {
  commandChat,
  connectToHub,
  handOverControls,
  isAgentRunning,
  whileOpening
} from './lab-connection'
import { labOptions } from './lab-options'

const LOCAL = { kind: 'local' } as const

/** The last step of the composer's own send, without the composer: same request, same host path. */
async function sendUserMessage({ chatId, text, images }: LabSendRequest): Promise<void> {
  const history = await callStructuredAgentSession(LOCAL, 'agentSession.history', {
    sessionId: chatId,
    direction: 'tail',
    limit: 1
  })
  const params = structuredAgentSessionMessageSendMutation({
    sessionId: chatId,
    clientOperationId: createStructuredAgentSessionOperationId(() => crypto.randomUUID()),
    expectedRuntimeFence: history.page.fence ?? null,
    delivery: 'queue-if-active',
    body: structuredAgentSessionSendBody(
      text,
      images.map((image) => ({ path: `${labOptions.workspace}/${image}`, previewUri: '' }))
    )
  })
  const answer = await callStructuredAgentSession<RpcResultByMethod['agentSession.send']>(
    LOCAL,
    'agentSession.send',
    params
  )
  if (!answer.ok) {
    throw new Error(`Orca refused the message: ${JSON.stringify(answer.refusal)}`)
  }
}

function whenStore(ready: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (ready()) {
      resolve()
      return
    }
    const stop = useAppStore.subscribe(() => {
      if (ready()) {
        stop()
        resolve()
      }
    })
  })
}

async function openDemoProject(): Promise<string> {
  await whenStore(() => useAppStore.getState().workspaceSessionReady)
  const store = useAppStore.getState()
  const added = await window.api.repos.add({ path: labOptions.workspace })
  if ('error' in added) {
    throw new Error(added.error)
  }
  const repoId = added.repo.id
  const main = () =>
    useAppStore.getState().worktreesByRepo[repoId]?.find((worktree) => worktree.isMainWorktree)
  while (!main()) {
    await store.fetchRepos({ runtimeEnvironmentId: null })
    await store.fetchWorktrees(repoId)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const worktreeId = main()!.id
  if (useAppStore.getState().activeWorktreeId !== worktreeId) {
    store.setActiveWorktree(worktreeId)
  }
  return worktreeId
}

let project: Promise<string> | null = null

type Opening = Pick<LabSendRequest, 'text' | 'images'>

/** Plays a scenario only as far as its first message. Orca starts the agent with that message. */
function openingOf(scenario: LabScenario, agent: LabAgentId): Promise<Opening | null> {
  return new Promise((resolve) => {
    const never = new Promise<never>(() => {})
    void scenario
      .play({
        agent,
        workspace: labOptions.workspace,
        user: (text, _reply, options) => {
          resolve({ text, images: options?.images ?? [] })
          return never
        },
        wake: () => never,
        wait: async () => {},
        instantly: (script) => script()
      })
      .then(() => resolve(null))
  })
}

/** A cold dev server takes seconds to load the chat, and the scenario should be seen from its start. */
async function composerShown(): Promise<void> {
  const giveUpAt = Date.now() + 20_000
  while (!document.querySelector('#root .ProseMirror') && Date.now() < giveUpAt) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

async function startAgentWith(chatId: string, opening: Opening, command: LabCommand) {
  commandChat(chatId, command)
  await sendUserMessage({ chatId, ...opening })
}

let opened: Promise<void> = Promise.resolve()

/** One at a time: opening a chat closes the ones before it, even one still being set up. */
export function openLabChat(agent: LabAgentId, scenarioId: string): Promise<void> {
  const next = whileOpening(() => opened.then(() => openChat(agent, scenarioId)))
  opened = next.catch(() => {})
  return next
}

/** Opens a new chat the way the New tab menu does, closes the ones before it, and plays a scenario. */
async function openChat(agent: LabAgentId, scenarioId: string): Promise<void> {
  const scenario = LAB_SCENARIOS.find((entry) => entry.id === scenarioId)
  if (!scenario) {
    throw new Error(
      `No scenario is called "${scenarioId}". Try one of: ${LAB_SCENARIOS.map(({ id }) => id).join(', ')}`
    )
  }
  project ??= openDemoProject().catch((error: unknown) => {
    project = null
    throw error
  })
  const worktreeId = await project
  const before = (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).map(
    (tab) => tab.id
  )
  const settlement = await settleAgentTabLaunch(
    launchAgentInNewTabWithOutcome({
      agent,
      worktreeId,
      requestId: crypto.randomUUID(),
      requestedSurface: 'chat'
    })
  )
  if (settlement.kind !== 'structured') {
    throw new Error(`Orca did not open the chat (${settlement.kind}).`)
  }
  handOverControls(settlement.sessionId)
  before.forEach((tabId) => useAppStore.getState().closeUnifiedTab(tabId))
  await composerShown()
  const opening = await openingOf(scenario, agent)
  if (opening) {
    await startAgentWith(settlement.sessionId, opening, {
      kind: 'scenario',
      id: scenario.id,
      openingSent: true
    })
  }
}

export async function runLabAction(chatId: string, action: LabAction): Promise<void> {
  if (isAgentRunning(chatId)) {
    commandChat(chatId, { kind: 'action', id: action.id, openingSent: false })
    return
  }
  await startAgentWith(
    chatId,
    { text: action.prompt, images: [] },
    { kind: 'action', id: action.id, openingSent: true }
  )
}

export function reportLabError(error: unknown): void {
  console.error('[chat-lab]', error)
  toast.error(`Chat lab: ${error instanceof Error ? error.message : String(error)}`)
}

/** After a page reload Orca restores the open chat, so the launch scenario only plays once. */
export async function startLab(): Promise<void> {
  connectToHub((request) => void sendUserMessage(request).catch(reportLabError))
  try {
    await whenStore(() => useAppStore.getState().workspaceSessionReady)
    const { activeWorktreeId, unifiedTabsByWorktree } = useAppStore.getState()
    const open = activeWorktreeId ? (unifiedTabsByWorktree[activeWorktreeId] ?? []) : []
    if (!open.some((tab) => tab.contentType === 'agent-session')) {
      await openLabChat(labOptions.agent, labOptions.scenario)
    }
  } catch (error) {
    reportLabError(error)
  }
}
