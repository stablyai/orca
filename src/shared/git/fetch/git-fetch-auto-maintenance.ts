import { findGitSubcommandIndex } from '../commands/git-command-classification'

// Why: Git 2.29 can auto-run commit-graph work before maintenance.auto became a gate.
// The other keys cover modern maintenance and legacy auto-gc without changing user config.
export const GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS = [
  '-c',
  'maintenance.auto=false',
  '-c',
  'maintenance.commit-graph.auto=0',
  '-c',
  'gc.auto=0'
] as const

const AUTO_MAINTENANCE_SUBCOMMANDS = new Set(['fetch', 'pull'])
const AUTO_MAINTENANCE_ACTION_SUBCOMMANDS = new Set(['remote', 'submodule'])
const AUTO_MAINTENANCE_CONFIG_KEY =
  /^(?:maintenance\.auto|maintenance\.commit-graph\.auto|gc\.auto)(?:=|$)/i

function isFetchLikeSubcommand(args: readonly string[], subcommandIndex: number): boolean {
  const subcommand = args[subcommandIndex]
  if (AUTO_MAINTENANCE_SUBCOMMANDS.has(subcommand)) {
    return true
  }
  if (!AUTO_MAINTENANCE_ACTION_SUBCOMMANDS.has(subcommand)) {
    return false
  }
  const action = args.slice(subcommandIndex + 1).find((arg) => !arg.startsWith('-'))
  return action === 'update'
}

function hasExplicitAutoMaintenanceConfig(
  args: readonly string[],
  subcommandIndex: number
): boolean {
  for (let index = 0; index < subcommandIndex; index += 1) {
    if (args[index] === '-c' && index + 1 < subcommandIndex) {
      if (AUTO_MAINTENANCE_CONFIG_KEY.test(args[index + 1])) {
        return true
      }
      index += 1
    }
  }
  return false
}

/** Suppress post-fetch auto-maintenance when a timeout or abort signal can kill the process tree and strand maintenance.lock. */
export function withFetchSkipAutoMaintenanceArgs(args: string[]): string[] {
  const subcommandIndex = findGitSubcommandIndex(args)
  if (subcommandIndex === -1 || !isFetchLikeSubcommand(args, subcommandIndex)) {
    return args
  }
  if (hasExplicitAutoMaintenanceConfig(args, subcommandIndex)) {
    return args
  }
  return [...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS, ...args]
}
