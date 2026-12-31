import type {
  AgentListResult,
  AgentReadResult,
  AgentSendResult,
  AgentSetWaitReasonResult,
  AgentShowResult,
  AgentWaitResult
} from '../../agent-conversations/agent-conversation-contracts'
import type { AgentLaunchResult } from '../../agent-launch/contracts/agent-launch-intent'

export type AgentRpcResults = {
  'agent.launch': AgentLaunchResult
  'agent.launchReplay': AgentLaunchResult
  'agent.list': AgentListResult
  'agent.read': AgentReadResult
  'agent.send': AgentSendResult
  'agent.setWaitReason': AgentSetWaitReasonResult
  'agent.show': AgentShowResult
  'agent.wait': AgentWaitResult
}
