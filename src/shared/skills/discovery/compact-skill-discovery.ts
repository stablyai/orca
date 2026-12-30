import type { DiscoveredSkill, SkillSourceKind } from './skills'

export type CompactDiscoveredSkill = {
  name: string
  description?: string | null
  sourceKind: SkillSourceKind
  pluginName?: string
  /** Index into `roots`; prepend `roots[rootIndex]` to `skillFilePath` to recover the full path. */
  rootIndex?: number
  /** Relative suffix under `roots[rootIndex]` when `rootIndex` is set, otherwise the full path. */
  skillFilePath: string
  /** Basename only, included only when plugin namespacing or an unsafe skill name needs it. */
  directoryPath?: string
  /** What the requested agent invokes the skill by, when that is not `name`. */
  invocationName?: string
}

export type CompactSkillDiscoveryResult = {
  compact: true
  roots: string[]
  skills: CompactDiscoveredSkill[]
}

/** Rebuild DiscoveredSkill rows from a `skills.discover-compact.v1` wire payload, dropping invalid root refs. */
export function expandCompactSkillDiscovery(
  roots: readonly string[],
  skills: readonly CompactDiscoveredSkill[]
): DiscoveredSkill[] {
  const expanded: DiscoveredSkill[] = []
  for (const row of skills) {
    if (row.rootIndex !== undefined && (row.rootIndex < 0 || row.rootIndex >= roots.length)) {
      continue
    }
    const rootPath = row.rootIndex !== undefined ? roots[row.rootIndex]! : ''
    const skillFilePath = rootPath ? `${rootPath}${row.skillFilePath}` : row.skillFilePath
    expanded.push({
      id: skillFilePath,
      name: row.name,
      description: row.description ?? null,
      providers: [],
      sourceKind: row.sourceKind,
      sourceLabel: '',
      ...(row.pluginName ? { pluginName: row.pluginName } : {}),
      ...(row.invocationName ? { invocationName: row.invocationName } : {}),
      rootPath,
      directoryPath: row.directoryPath ?? '',
      skillFilePath,
      installed: true,
      updatedAt: null
    })
  }
  return expanded
}
