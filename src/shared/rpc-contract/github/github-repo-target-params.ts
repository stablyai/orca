import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { normalizeGhAccountBinding } from '../../github/accounts/account-binding'
import { OptionalBoolean, OptionalString, requiredString } from '../rpc-param-primitives'
import { OptionalExecutionHostId } from '../workspaces/worktree-params'

export const RepoSelector = lazyZodSchema(() =>
  z.object({
    repo: requiredString('Missing repo selector')
  })
)

/** `repoHostId` narrows a repo id set up on several hosts. */
export const RepoWithHost = lazyZodSchema(() =>
  RepoSelector.extend({ repoHostId: OptionalExecutionHostId })
)

export const GitHubRepoIssueSource = lazyZodSchema(() =>
  RepoWithHost.extend({
    preference: z.enum(['auto', 'origin', 'upstream']).optional(),
    confirmNoGitHubRemote: OptionalBoolean
  })
)

/** `repo.issueCommandRead`: `wakeWslDistro` marks a launch, which may start a stopped WSL distro; older hosts drop it. */
export const RepoIssueCommandRead = lazyZodSchema(() =>
  RepoSelector.extend({ wakeWslDistro: OptionalBoolean })
)

/** `github.repoSlug` / `repoUpstream`: `wakeWslDistro` marks the user's own pick; older hosts drop it. */
export const RepoIdentityRead = lazyZodSchema(() =>
  RepoSelector.extend({ wakeWslDistro: OptionalBoolean })
)

export const SlugRepo = lazyZodSchema(() =>
  z.object({
    owner: requiredString('Missing owner'),
    repo: requiredString('Missing repo'),
    // Preserve Enterprise host through parsing for host-qualified gh requests.
    host: OptionalString
  })
)

export const RepoWithGitHubTarget = lazyZodSchema(() =>
  RepoSelector.extend({ ownerRepo: SlugRepo.optional() })
)

export const OptionalGhAccountExpectation = lazyZodSchema(() =>
  z
    .unknown()
    .transform((value, ctx) => {
      if (value === undefined || value === null) {
        return value
      }
      const binding = normalizeGhAccountBinding(value)
      if (!binding) {
        ctx.addIssue({ code: 'custom', message: 'Invalid GitHub account expectation' })
        return z.NEVER
      }
      return binding
    })
    .optional()
)

export const RepoWithGitHubAccountExpectation = lazyZodSchema(() =>
  RepoWithGitHubTarget.extend({
    expectedGhAccount: OptionalGhAccountExpectation
  })
)

/** `github.listLabels`: `includeColors` requests `{ name, color }` entries; older hosts drop it and return `string[]`. */
export const RepoLabelsParams = lazyZodSchema(() =>
  RepoWithGitHubAccountExpectation.extend({
    includeColors: OptionalBoolean
  })
)
