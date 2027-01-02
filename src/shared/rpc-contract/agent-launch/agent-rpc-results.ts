import type {
  AgentContinuationResult,
  AgentListResult,
  AgentReadResult,
  AgentSendResult,
  AgentShowResult,
  AgentWaitResult
} from '../../agent-conversations/agent-conversation-contracts'
import type { AgentLaunchResult } from '../../agent-launch/contracts/agent-launch-intent'

export type AgentRpcResults = {
  'agent.launch': AgentLaunchResult
  'agent.launchReplay': AgentLaunchResult
  'agent.list': AgentListResult
  'agent.prepareContinuation': AgentContinuationResult
  'agent.read': AgentReadResult
  'agent.send': AgentSendResult
  'agent.show': AgentShowResult
  'agent.wait': AgentWaitResult
}
