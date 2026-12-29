import type { CatalogOption } from '../catalog-providers/agent-session-option-catalog-types'
import type { AgentSessionModelCatalogResult } from '../../agent-session-model-catalog-wire'
import { agentSessionEffortLevels } from '../model-catalog/agent-session-effort-levels'
import { listedModelDescribing } from '../model-catalog/structured-agent-session-listed-model'
import { CURSOR_CHAT_EFFORT_IDS } from '../catalog-providers/agent-session-option-catalog-gemini-cursor'
import {
  AGENT_DEFAULT_EFFORT,
  splitEffort,
  ULTRACODE_EFFORT
} from '../../../native-chat/input/session-options/native-chat-effort-levels'

export const PI_THINKING_LEVELS: readonly string[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const
const rank = (level: string): number => PI_THINKING_LEVELS.indexOf(level === 'none' ? 'off' : level)

export function catalogEffortLevels(controls: readonly CatalogOption[]): string[] | undefined {
  const effort = controls.find((option) => option.id === 'effort')
  return effort?.kind.type === 'select'
    ? effort.kind.choices.map((choice) => choice.value)
    : undefined
}

/** Pi uses higher-first, then lower; unknown support preserves opaque intent. */
export function effectiveAgentEffort(
  effort: string | undefined,
  supported: readonly string[] | undefined
): string | undefined {
  if (!effort || !supported?.length || supported.includes(effort) || rank(effort) === -1) {
    return effort
  }
  const ranked = supported.filter((level) => rank(level) !== -1).sort((a, b) => rank(a) - rank(b))
  return ranked.find((level) => rank(level) >= rank(effort)) ?? ranked.at(-1) ?? effort
}

/** The effort a saved pick runs under its saved model: one the model's row in a finished saved listing
 *  lacks gives way to the model's default (Cursor's chat spelling of a level counts as it). Pi clamps
 *  instead; unlisted, unprobed or unverified models keep the pick. A model without Ultracode keeps
 *  the level picked with it. */
export function savedEffectiveEffort(
  { model, effort }: { model?: string; effort?: string },
  agent: string,
  {
    inventory,
    listedModelIds
  }: { inventory: AgentSessionModelCatalogResult; listedModelIds?: readonly string[] }
): string | undefined {
  if (agent === 'claude' && effort === AGENT_DEFAULT_EFFORT) {
    return undefined
  }
  const row =
    model && listedModelIds && inventory.origin !== 'unknown' && agent !== 'pi'
      ? listedModelDescribing(inventory.models, listedModelIds, model)
      : undefined
  const levels = agentSessionEffortLevels(row)
  if (!effort || !levels) {
    return effort
  }
  const spelled = agent === 'cursor' ? CURSOR_CHAT_EFFORT_IDS.get(effort) : undefined
  if (levels.has(effort) || (spelled !== undefined && levels.has(spelled))) {
    return effort
  }
  const { level, ultracode } = splitEffort(effort)
  return !ultracode
    ? undefined
    : levels.has(ULTRACODE_EFFORT)
      ? effort
      : level !== undefined && levels.has(level)
        ? level
        : undefined
}
