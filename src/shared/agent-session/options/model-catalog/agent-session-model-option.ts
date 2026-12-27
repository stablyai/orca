import type { AgentSessionOptionChoice } from '../../agent-session-wire'

export type AgentSessionModelOption = {
  resolvedModel?: string | null
  effortsKnown?: false
  id: string
  label: string
  description?: string
  isDefault: boolean
  /** A running model its listing lacks; never folded, nor counted when folding listed rows. */
  runningOnly?: true
  /** Outside the agent's own model scope in the asking context; pickers list it only when current or searched. */
  hidden?: true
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
  /** Context window budgets this model offers; absent means the provider lists only one. */
  contextWindows?: AgentSessionOptionChoice[]
  /** Provider default context window id, when it names one of `contextWindows`. */
  defaultContextWindow?: string
  /** Whether the model runs Approve for me; absent is unknown, which neither offers nor launches it. */
  supportsAutoMode?: boolean
  /** Provider tier IDs beyond standard; capable clients replace Fast with one speed choice including default. Absence means unknown. */
  serviceTiers?: AgentSessionOptionChoice[]
}
