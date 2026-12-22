import type { AgentSessionOptionChoice } from '../../agent-session-wire'
import type { ModelChoiceGroup } from './model-choice-group'

export type { ModelChoiceGroup }

export type AgentSessionModelOption = {
  resolvedModel?: string | null
  effortsKnown?: false
  id: string
  label: string
  description?: string
  /** Provider/select group the agent placed this model under; absent for a flat list. */
  group?: ModelChoiceGroup
  isDefault: boolean
  /** A running model its listing lacks; never folded, nor counted when folding listed rows. */
  runningOnly?: true
  defaultEffort?: string
  /** Transient display declaration; null is observed unknown, absence supplies no evidence. */
  declaredDefaultEffort?: string | null
  efforts: AgentSessionOptionChoice[]
  /** Each level is its own model id, so a switch to this model carries no level. */
  levelVariants?: true
  /** Additional structured-chat choices; never CLI effort arguments. Older hosts omit this. */
  chatEfforts?: AgentSessionOptionChoice[]
  /** Provider catalog fact. Absent means the host could not determine support. */
  supportsFastMode?: boolean
  /** Whether this model runs Fast until the person picks; absent is off. */
  defaultFastMode?: boolean
  /** Whether the model runs Approve for me; absent is unknown, which neither offers nor launches it. */
  supportsAutoMode?: boolean
  /** Provider tier IDs beyond standard; capable clients replace Fast with one speed choice including default. Absence means unknown. */
  serviceTiers?: AgentSessionOptionChoice[]
}
