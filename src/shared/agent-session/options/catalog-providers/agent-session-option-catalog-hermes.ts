import { agentProfileCatalogOption } from '../../../agent-launch/profiles/agent-profile-option'
import type { AgentSessionOptionCatalog } from './agent-session-option-catalog-types'

/** Launch-only options: Hermes chats read Arguments on the host instead of seeded choices. */
export const HERMES_LAUNCH_OPTION_CATALOG: AgentSessionOptionCatalog = {
  models: [],
  modelApply: {},
  unknownModelOptions: [agentProfileCatalogOption('hermes')]
}
