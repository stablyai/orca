// parseOrcaYaml can only read keys listed here, so this stays the full top-level key set.
export const ORCA_YAML_TOP_LEVEL_KEYS = [
  'icon',
  'badgeColor',
  'scripts',
  'setupAgentStartupPolicy',
  'issueCommand',
  'defaultTabs',
  'commands',
  'secrets',
  'environmentRecipes',
  'worktree'
] as const
