import type { AgentHooksStatusResult } from '../../agent-hook-listener/configuration/agent-hook-types'

export type AgentHookRpcResults = {
  'agentHooks.getClaudeSideloadPolicy': { blocked: boolean }
  'agentHooks.status': AgentHooksStatusResult
}
