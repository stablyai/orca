import type {
  AgentListResult,
  AgentReadResult,
  AgentSendResult,
  AgentShowResult,
  AgentWaitResult
} from '../../agent-conversations/agent-conversation-contracts'
import type { AgentLaunchResult } from '../../agent-launch/contracts/agent-launch-intent'

import type {
  PermissionAnswerResult,
  PermissionListResult
} from '../../agent-conversations/agent-owner-control-contracts'

export type AgentRpcResults = {
  'agent.launch': AgentLaunchResult
  'agent.launchReplay': AgentLaunchResult
  'agent.list': AgentListResult
  'agent.read': AgentReadResult
  'agent.send': AgentSendResult
  'agent.show': AgentShowResult
  'agent.wait': AgentWaitResult
  'permission.list': PermissionListResult
  'permission.answer': PermissionAnswerResult
}
