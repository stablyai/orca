// GET /v1/cloud-bots/repo-options: what New bot → Orca Cloud can pick, as the connector resolves it
// from the team's GitHub installations and Orca Cloud environments. Proposed additive C1 route; it
// moves into the wire once the tech lead accepts it. Loose like every C1 response.
import * as z from 'zod'

export const RepoOptionEnvironment = z.looseObject({
  environmentId: z.string().min(1),
  name: z.string(),
  activeBuildId: z.string().nullable(),
  machineSize: z.enum(['standard', 'large']).catch('standard'),
  /** A bot can't use an environment with secret env vars (`environment_has_secrets`). */
  hasSecrets: z.boolean()
})
export type RepoOptionEnvironment = z.infer<typeof RepoOptionEnvironment>

export const RepoOption = z.looseObject({
  githubRepoId: z.number().int().positive(),
  fullName: z.string(),
  installationId: z.number().int().positive(),
  defaultBranch: z.string(),
  environments: z.array(RepoOptionEnvironment)
})
export type RepoOption = z.infer<typeof RepoOption>

export const ListRepoOptionsResponse = z.looseObject({
  repos: z.array(RepoOption),
  /** Where to install the Orca GitHub App when no repo is listed. */
  installUrl: z.url().optional()
})
export type ListRepoOptionsResponse = z.infer<typeof ListRepoOptionsResponse>
