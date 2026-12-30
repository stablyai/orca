import { findGitSubcommandIndex, hasLeadingGitConfig } from '../commands/git-command-classification'

export const GIT_DISABLE_FSMONITOR_CONFIG_ARGS = ['-c', 'core.fsmonitor='] as const

const FSMONITOR_CONFIG_KEY = /^core\.fsmonitor(?:=|$)/i
const ALWAYS_SKIP_FSMONITOR_SUBCOMMANDS = new Set(['worktree'])

/** Prevent background and worktree-management git commands from auto-spawning persistent fsmonitor daemons per dormant worktree. */
export function withBackgroundNoFsmonitorArgs(
  args: string[],
  admissionTier: string | undefined
): string[] {
  const subcommandIndex = findGitSubcommandIndex(args)
  if (subcommandIndex === -1) {
    return args
  }
  const subcommand = args[subcommandIndex]
  // Config reads never refresh the index. Injecting an override here hides the configured monitor.
  if (subcommand === 'config') {
    return args
  }
  const shouldSkip =
    admissionTier === 'background' || ALWAYS_SKIP_FSMONITOR_SUBCOMMANDS.has(subcommand)
  if (!shouldSkip || hasLeadingGitConfig(args, subcommandIndex, FSMONITOR_CONFIG_KEY)) {
    return args
  }
  return [...GIT_DISABLE_FSMONITOR_CONFIG_ARGS, ...args]
}
