export const REPO_LUCIDE_ICON_NAMES = [
  'Folder',
  'Code2',
  'SquareTerminal',
  'Bot',
  'Package',
  'Database',
  'Globe',
  'Server',
  'Cpu',
  'Layers',
  'Braces',
  'Rocket',
  'Wrench',
  'Briefcase',
  'Building2',
  'Palette',
  'Gauge',
  'Sparkles',
  'Shapes',
  'Box'
] as const

export type RepoLucideIconName = (typeof REPO_LUCIDE_ICON_NAMES)[number]

const names = new Set<string>(REPO_LUCIDE_ICON_NAMES)

export function isRepoLucideIconName(name: string): name is RepoLucideIconName {
  return names.has(name)
}
