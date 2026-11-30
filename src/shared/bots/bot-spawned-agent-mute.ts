// Agents started by a bot report to that bot: finished turns, questions and bells stay quiet,
// while permission prompts still reach the person so blocked agents do not silently stall.
import type { AgentSessionAttentionEdge } from '../agent-session/view/agent-session-attention'
import type { AgentStatusOrchestrationContext } from '../agent-status/contracts/agent-status-types'
import { isAskUserQuestionTool } from '../agent-status/lifecycle/agent-question-answered-intent'
import { CODEX_ASYNC_QUESTION_TOOL } from '../native-chat/input/questions/codex-async-question-input'
import { reportsToCoordinator } from '../orchestration/workers/dispatched-worker-attention'
import type { CrossStoreWorkspaceLineage } from '../worktree/lineage-types'
import { nearestBotHome } from './bot-workspace-owner'

/** A bot's home, a workspace nested below one, or neither. */
export type BotWorkspacePlace = 'home' | 'below-home' | null

/** A cross-store parent recorded from a bot hand-over or a create under a bot on another store. */
export function isCrossStoreParentBotOwned(
  lineage: Pick<CrossStoreWorkspaceLineage, 'capture' | 'parent'> | undefined
): boolean {
  return lineage?.capture.source === 'bot-hand-over' || lineage?.parent.botOwned === true
}

export function botWorkspacePlace(
  identity: string,
  parentIdentityOf: (identity: string) => string | undefined,
  homeIdentities: ReadonlySet<string>
): BotWorkspacePlace {
  const isHome = (candidate: string): boolean => homeIdentities.has(candidate)
  if (isHome(identity)) {
    return 'home'
  }
  return nearestBotHome(identity, parentIdentityOf, isHome) === undefined ? null : 'below-home'
}

/** An alert without a host narrows to a place only when every same-id copy agrees. */
export function agreedBotWorkspacePlace(places: readonly BotWorkspacePlace[]): BotWorkspacePlace {
  const [first = null] = places
  return places.every((place) => place === first) ? first : null
}

/** Runs below a bot's home, or inside the home as a dispatched worker. The bot's own chats are neither. */
export function isBotSpawnedAgent(
  place: BotWorkspacePlace,
  reportsToParent: () => boolean
): boolean {
  return place === 'below-home' || (place === 'home' && reportsToParent())
}

export type BotSpawnedAgentNews = {
  agentState: string | undefined
  toolName?: string
  /** A chat raises every prompt as `blocked`; its edge says when all pending prompts are questions. */
  asksOnlyQuestions?: boolean
}

/** A chat edge as the gate reads it. A settling turn with an unmarked waiting prompt stays loud. */
export function botSpawnedChatNews(
  edge: AgentSessionAttentionEdge,
  agentState: string
): BotSpawnedAgentNews {
  if (edge.type === 'prompt') {
    return { agentState, asksOnlyQuestions: edge.prompt.asksOnlyQuestions }
  }
  return edge.completion.awaitingUser === true
    ? { agentState: 'blocked', asksOnlyQuestions: edge.completion.asksOnlyQuestions }
    : { agentState }
}

/** A hook waits on a question tool, or a chat waits only on questions. An approval title yields `blocked`, outranking any stale question tool. */
function isQuestion(news: BotSpawnedAgentNews): boolean {
  return news.agentState === 'waiting'
    ? isAskUserQuestionTool(news.toolName) || news.toolName === CODEX_ASYNC_QUESTION_TOOL
    : news.agentState === 'blocked' && news.asksOnlyQuestions === true
}

/** Needs the person to approve something: any needs-input stop that is not a question. */
function isPermissionPrompt(news: BotSpawnedAgentNews): boolean {
  return (news.agentState === 'blocked' || news.agentState === 'waiting') && !isQuestion(news)
}

/** A bot-spawned agent's finished turns, questions and bells stay quiet; permission prompts stay loud. */
export function isBotSpawnedNewsMuted(
  news: BotSpawnedAgentNews,
  readPlace: () => BotWorkspacePlace,
  readOrchestration: () => AgentStatusOrchestrationContext | undefined
): boolean {
  if (isPermissionPrompt(news)) {
    return false
  }
  return isBotSpawnedAgent(readPlace(), () => reportsToCoordinator(readOrchestration()))
}
