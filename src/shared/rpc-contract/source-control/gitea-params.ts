import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalBoolean, OptionalFiniteNumber, OptionalString } from '../rpc-param-primitives'
import { FullGitObjectId } from './git-core-params'
import { RepoSelector } from './gitlab-params'
import {
  GITEA_MERGE_METHODS,
  GITEA_PR_LIST_STATES
} from '../../source-control/gitea/gitea-pr-types'

// Every read resolves the workspace's remote before it calls Gitea; `wakeWslDistro` is set only by a user act.
const GiteaRepoRead = lazyZodSchema(() =>
  RepoSelector.extend({
    /** Set only by a user act (phones: Refresh or Retry); may start a stopped WSL distro. Older hosts drop it. */
    wakeWslDistro: OptionalBoolean
  })
)

export const GiteaListPRs = lazyZodSchema(() =>
  GiteaRepoRead.extend({
    state: z.enum(GITEA_PR_LIST_STATES).optional(),
    page: OptionalFiniteNumber,
    perPage: OptionalFiniteNumber,
    query: OptionalString
  })
)

export const GiteaPRNumber = lazyZodSchema(() =>
  GiteaRepoRead.extend({ number: z.number().int().positive() })
)

export const GiteaPRDetails = GiteaPRNumber

export const GiteaPRChecks = lazyZodSchema(() =>
  GiteaPRNumber.extend({
    /** The head the phone shows; the host reads this commit rather than the PR's current head. */
    headSha: OptionalString
  })
)

export const GiteaPRFiles = lazyZodSchema(() =>
  GiteaPRNumber.extend({
    /** Carried through so the phone's viewed-file memory stays keyed to one head. */
    headSha: OptionalString
  })
)

export const GiteaPRDiff = lazyZodSchema(() =>
  GiteaPRNumber.extend({
    filePath: OptionalString,
    /** A folded large diff is read in full only once the phone asks. */
    expand: z.boolean().optional(),
    headSha: OptionalString
  })
)

/** `expectedHeadSha`: the head the phone reviewed; the host refuses the merge if the PR moved past it. */
export const GiteaMergePR = lazyZodSchema(() =>
  GiteaPRNumber.extend({
    method: z.enum(GITEA_MERGE_METHODS).optional(),
    expectedHeadSha: FullGitObjectId.transform((sha) => sha.toLowerCase())
      .nullable()
      .optional(),
    title: OptionalString,
    message: OptionalString
  })
)
