import { findGitSubcommandIndex } from '../commands/git-command-classification'
import { readGitCommandFailureText } from '../commands/git-command-failure-text'

/**
 * Git exits non-zero for an unreachable submodule even though the requested refs already arrived.
 * Never skip submodules up front: once a ref moved, no later fetch brings the commits a rebase needs.
 */
export async function fetchDespiteSubmoduleFailure<T>(
  args: readonly string[],
  runFetch: (args: string[]) => Promise<T>
): Promise<T> {
  try {
    return await runFetch([...args])
  } catch (error) {
    // Git reaches submodules only after the main repository's own fetch succeeded.
    if (!/^Fetching submodule /m.test(readGitCommandFailureText(error))) {
      throw error
    }
    const optionIndex = findGitSubcommandIndex(args) + 1
    return runFetch([
      ...args.slice(0, optionIndex),
      '--no-recurse-submodules',
      ...args.slice(optionIndex)
    ])
  }
}
