import type { CatalogOption } from '../catalog-providers/agent-session-option-catalog-types'
import type { AgentSessionModelCatalogResult } from '../../agent-session-model-catalog-wire'
import { agentSessionEffortLevels } from '../model-catalog/agent-session-effort-levels'
import { listedModelDescribing } from '../model-catalog/structured-agent-session-listed-model'
import { CURSOR_CHAT_EFFORT_IDS } from '../catalog-providers/agent-session-option-catalog-gemini-cursor'
import { supportedEffortChoices } from '../model-catalog/structured-agent-session-discovered-model'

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
 *  instead; unlisted, unprobed or unverified models keep the pick. `standIn` is that default. */
export function savedEffectiveEffort(
  { model, effort }: { model?: string; effort?: string },
  agent: string,
  {
    inventory,
    listedModelIds
  }: { inventory: AgentSessionModelCatalogResult; listedModelIds?: readonly string[] }
): { effort?: string; standIn?: string } {
  const row =
    model && listedModelIds && inventory.origin !== 'unknown' && agent !== 'pi'
      ? listedModelDescribing(inventory.models, listedModelIds, model)
      : undefined
  const levels = agentSessionEffortLevels(row)
  const supported = levels
    ? new Set(
        supportedEffortChoices(
          agent,
          model ?? '',
          [...levels].map((value) => ({ value, label: value }))
        ).map((choice) => choice.value)
      )
    : undefined
  if (!effort || !levels) {
    return { effort }
  }
  const spelled = agent === 'cursor' ? CURSOR_CHAT_EFFORT_IDS.get(effort) : undefined
  if (supported?.has(effort) || (spelled !== undefined && supported?.has(spelled))) {
    return { effort }
  }
  const standIn = row?.defaultEffort
  // Models run 'none' (reasoning off) without listing it, so no default stands in for it.
  return standIn && effort !== 'none' && supported?.has(standIn) ? { standIn } : {}
}
