import type {
  AgentCliUpdateCheckResult,
  AgentCliUpdateRunResult
} from '../../agent-launch/installation/agent-cli-update'
import type { AgentCliPolicy } from '../../updater/agent-cli-update-mode'
import type { AgentCliUpdateMode } from '../../updater/automatic-update-mode'

export type AgentCliConsentReply = {
  revision: string
  explicit: boolean
  stored: AgentCliUpdateMode
  effective: AgentCliUpdateMode
  policy: AgentCliPolicy
  canAuto: boolean
}

export type AgentCliUpdateRpcResults = {
  'agentCliUpdate.check': AgentCliUpdateCheckResult
  /** Only the desktop's own window gets the `installationId`. */
  'agentCliUpdate.consentGet': AgentCliConsentReply & { installationId?: string }
  'agentCliUpdate.consentSet': AgentCliConsentReply
  'agentCliUpdate.run': AgentCliUpdateRunResult
}
