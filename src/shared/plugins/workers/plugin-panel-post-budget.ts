import {
  createPanelMessageBudget,
  measureStructuredCloneMessage,
  type StructuredCloneRefusal
} from '../frames/plugin-panel-message-budget'
import {
  PLUGIN_PANEL_POST_MAX_BYTES,
  PLUGIN_PANEL_POST_RATE_LIMIT
} from './plugin-panel-bridge-protocol'

export function createPanelPostBudget(now: () => number = () => Date.now()) {
  const budget = createPanelMessageBudget({
    ...PLUGIN_PANEL_POST_RATE_LIMIT,
    maxBytes: PLUGIN_PANEL_POST_MAX_BYTES
  })
  return (payload: unknown): StructuredCloneRefusal | 'rate_limited' | null => {
    const size = measureStructuredCloneMessage(payload ?? null, PLUGIN_PANEL_POST_MAX_BYTES)
    const refusal = budget.admit(now(), size.bytes)
    return refusal === 'oversized' ? (size.refusal ?? 'bytes') : refusal
  }
}
