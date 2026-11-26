import { quoteStartupArg } from '../agent-launch/startup/tui-agent-startup-shell'
import { displayPrRepo } from './workspace-pr-refs'
/** Where a fresh follow-up's receipt sends the agent; valid only in a prompt with YOUR WORKSPACE. */
export const FOLLOW_UP_ADOPT_POINTER =
  'If you opened it, adopt it with the worktree adopt command under YOUR WORKSPACE above.'
/** The same direction for a prompt Orca had to send without YOUR WORKSPACE. */
export const FOLLOW_UP_ADOPT_FALLBACK =
  'If you opened it, ask your coordinator how to adopt it; this prompt has no adopt command for your workspace.'

/** A delivered prompt without YOUR WORKSPACE must not point to it: the final workspace lookup can
 *  fail after placement, so the receipt is rendered against the prompt actually sent. */
export function followUpAdoptDirections(taskSpec: string, hasWorkspaceBlock: boolean): string {
  return hasWorkspaceBlock
    ? taskSpec
    : taskSpec.replaceAll(FOLLOW_UP_ADOPT_POINTER, FOLLOW_UP_ADOPT_FALLBACK)
}

// Placeholders the reader fills in say so (<your-worktree-path>, <parent-workspace-id>); bare ones
// such as <path> and <workspace id> in the design copy are values Orca substitutes.
export const workspacePrCopy = {
  summary: 'Adopt an existing git worktree into Orca.',
  usage: 'orca worktree adopt --path <path> --parent-worktree <selector> [--json]',
  pathHelp: 'Path to an existing git worktree.',
  parentHelp: 'Parent workspace selector (required), for example "id:<parent-workspace-id>".',
  preamble: (
    cli: string,
    name: string,
    path: string,
    id: string,
    parentArgument = quoteStartupArg(`id:${id}`, 'posix')
  ) => `=== YOUR WORKSPACE ===
Your Orca workspace is ${name}, at ${path}.
For changes and pull requests in ${id.startsWith('folder:') ? 'a' : 'another'} registered project, create a workspace:
  ${cli} worktree create --repo <project> --name <short-name> --parent-worktree ${parentArgument}
Use ${cli} repo list to find projects. If a project is missing or inaccessible, ask your coordinator.
If you already made a git worktree, adopt it before reporting completion:
  ${cli} worktree adopt --path "<your-worktree-path>" --parent-worktree ${parentArgument}
Read-only and test scratch copies are fine anywhere, but don't push from them or open PRs from them.`,
  worker: (
    repo: string,
    number: number,
    cli: string,
    id: string,
    parentArgument = quoteStartupArg(`id:${id}`, 'posix')
  ) =>
    `At report time, Orca found no workspace for ${repo} under your workspace (cited: #${number}). Take no action now. If you opened it, your coordinator may resume you to run: ${cli} worktree adopt --path "<your-worktree-path>" --parent-worktree ${parentArgument}`,
  /** The receipt as a fresh follow-up agent reads it: resumed, it may act; its preamble has the command. */
  followUp: (repo: string, number: number) =>
    `At report time, Orca found no workspace for ${repo} under your workspace (cited: #${number}). ${FOLLOW_UP_ADOPT_POINTER}`,
  coordinator: (repo: string, number: number, cli = 'orca') =>
    `Orca: At report time, no workspace was found for ${repo} under this worker (cited: #${number}). If the worker opened it, resume the worker to run the ${cli} worktree adopt command (with --path and --parent-worktree) from its completion receipt.`,
  adopted: (path: string, parent: string) =>
    `Adopted ${path} under ${parent}. It is visible in Orca; its pull requests and checks follow the worktree's own branch.`,
  already: (path: string, parent: string) => `${path} is already visible in Orca under ${parent}.`,
  not_a_project_worktree: (path: string) =>
    `${path} is not a git worktree of a registered project on this host. Ask your coordinator.`,
  main_checkout: (path: string, cli = 'orca') =>
    `${path} is the project's main checkout and can't be adopted. Orca did not change it. For new changes, use ${cli} worktree create; for an existing PR, ask your coordinator.`,
  parent_required: () => 'Choose a parent with --parent-worktree "id:<parent-workspace-id>".',
  parent_unavailable: () =>
    'Orca could not find the worktree and the parent workspace together on this host. Check the --path and --parent-worktree values.',
  parent_cycle: () => 'That parent would create a workspace lineage cycle. Choose another parent.',
  ownership_conflict: (path: string) =>
    `${path} has existing task ownership or conflicting workspace records. Orca did not change it. Ask your coordinator.`,
  parent_conflict: (path: string) =>
    `${path} is already linked to a different parent. Orca did not change it. Ask your coordinator.`,
  adopt_failed: (path: string) =>
    `Orca could not finish adopting ${path}. Retry once; if it fails again, ask your coordinator.`
}

/** The outside pull requests of a stored completion check (message payload or task result). */
export function reportedWorkspacePrRefs(
  payload: string | null | undefined
): { repo: string; number: number }[] {
  try {
    const check = JSON.parse(payload ?? '{}').workspaceCheck
    if (check?.version !== 1 || !Array.isArray(check.outside)) {
      return []
    }
    return check.outside.slice(0, 5).flatMap((ref: unknown) => {
      if (
        !ref ||
        typeof ref !== 'object' ||
        !('owner' in ref) ||
        !('repo' in ref) ||
        !('number' in ref) ||
        !('forgeHost' in ref)
      ) {
        return []
      }
      if (
        typeof ref.owner !== 'string' ||
        typeof ref.repo !== 'string' ||
        typeof ref.forgeHost !== 'string' ||
        typeof ref.number !== 'number'
      ) {
        return []
      }
      return [
        {
          repo: displayPrRepo({ forgeHost: ref.forgeHost, owner: ref.owner, repo: ref.repo }),
          number: ref.number
        }
      ]
    })
  } catch {
    return []
  }
}

export function reportedWorkspacePrLines(
  payload: string | null | undefined,
  cli = 'orca'
): string[] {
  return reportedWorkspacePrRefs(payload).map((ref) =>
    workspacePrCopy.coordinator(ref.repo, ref.number, cli)
  )
}
