/** agy lists each level of a model family as "<family>-<level>" or "<family>:<level>". */
export const ANTIGRAVITY_EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

export type AntigravityEffortLevel = (typeof ANTIGRAVITY_EFFORT_LEVELS)[number]

export const ANTIGRAVITY_LEVEL_SUFFIX = new RegExp(
  `^(.+)[-:](${ANTIGRAVITY_EFFORT_LEVELS.join('|')})$`
)

/** A leveled Antigravity id names its effort, so no separate effort may override it (#45701). */
export function isAntigravityLeveledModel(agent: string, modelId: string): boolean {
  return agent === 'antigravity' && ANTIGRAVITY_LEVEL_SUFFIX.test(modelId)
}

export function parseAntigravityLevelModelId(
  modelId: string
): { family: string; separator: '-' | ':'; level: AntigravityEffortLevel } | null {
  const match = ANTIGRAVITY_LEVEL_SUFFIX.exec(modelId)
  if (!match) {
    return null
  }
  const family = match[1]
  const separator = modelId[family.length] === ':' ? ':' : '-'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: regex only matches ANTIGRAVITY_EFFORT_LEVELS.
  return { family, separator, level: match[2] as AntigravityEffortLevel }
}

/** agy's TUI runs its default model for a leveled id that conflicts with --effort (#39556).
 *  A gateway's `:<level>` id is the model itself, and its family may not be one. */
export function composeAntigravityLaunchModel(modelId: string, effort: unknown): string {
  const parsed = parseAntigravityLevelModelId(modelId)
  return typeof effort === 'string' && parsed?.separator === '-' && parsed.level !== effort
    ? parsed.family
    : modelId
}
