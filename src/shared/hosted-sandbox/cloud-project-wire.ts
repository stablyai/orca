// Wire contract for Cloud projects (cloud/apps/sandbox-control/src/cloud-project-routes.ts, behind
// CLOUD_PROJECTS). A Cloud project is the Cloud half of a desktop Project and shares the environment
// id. Objects are loose so the control plane can add fields; variable values never cross this wire
// toward the desktop (write-only).
import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { HOSTED_SANDBOX_MACHINE_SIZES } from './hosted-sandbox-wire'
import { HOSTED_ENVIRONMENT_ENV_VAR_NAME, HOSTED_ENVIRONMENT_ID } from './hosted-environment-wire'

export const CLOUD_PROJECT_ID = HOSTED_ENVIRONMENT_ID
export const CLOUD_PROJECT_VARIABLE_NAME = HOSTED_ENVIRONMENT_ENV_VAR_NAME
export const CLOUD_PROJECT_MAX_NAME_CHARS = 80
export const CLOUD_PROJECT_MAX_VARIABLE_VALUE_BYTES = 8 * 1024

export const CLOUD_PROJECT_SECRET_STAGES = ['build', 'runtime', 'both'] as const
export type CloudProjectSecretStage = (typeof CLOUD_PROJECT_SECRET_STAGES)[number]

/** Where a variable's value comes from: project (shared), personal, or one workspace (thread). */
export const CLOUD_PROJECT_VARIABLE_SCOPES = ['project', 'personal', 'thread'] as const
export type CloudProjectVariableScope = (typeof CLOUD_PROJECT_VARIABLE_SCOPES)[number]

export type CloudProjectRepoInput = { url: string; defaultBranch?: string | null }
export type CloudProjectSecretDeclaration = { name: string; stage: CloudProjectSecretStage }

/** POST /v1/cloud-projects. Strict on the server: only these fields. */
export type CloudProjectCreateInput = {
  name: string
  repos: CloudProjectRepoInput[]
  envVars?: Record<string, string>
  secrets?: CloudProjectSecretDeclaration[]
}

/** PATCH /v1/cloud-projects/:id. envVars and secrets each replace the stored set wholesale. */
export type CloudProjectUpdateInput = Partial<CloudProjectCreateInput> & {
  expectedRevision?: number
}

const ProjectId = lazyZodSchema(() => z.string().regex(CLOUD_PROJECT_ID))
const Millis = lazyZodSchema(() => z.number().int().nonnegative())

export const CloudProjectRepoSchema = lazyZodSchema(() =>
  z.looseObject({
    url: z.string().min(1).max(2048),
    fullName: z.string().max(256).nullable(),
    defaultBranch: z.string().max(255).nullable().optional()
  })
)

export const CloudProjectViewSchema = lazyZodSchema(() =>
  z.looseObject({
    id: ProjectId,
    name: z.string().max(256),
    repos: z.array(CloudProjectRepoSchema).max(50),
    machineSize: z.enum(HOSTED_SANDBOX_MACHINE_SIZES),
    envVars: z.record(z.string(), z.string()),
    secrets: z.array(
      z.looseObject({ name: z.string().max(128), stage: z.enum(CLOUD_PROJECT_SECRET_STAGES) })
    ),
    automatic: z.boolean().optional(),
    revision: z.number().int().nonnegative(),
    updatedAt: Millis
  })
)
export type CloudProjectView = z.infer<typeof CloudProjectViewSchema>

/** Listed by GET /v1/cloud-projects while the control plane runs multi-repo projects (CLOUD_MULTI_REPO). */
export const CLOUD_PROJECT_FEATURE_MULTI_REPO = 'multi-repo'

export const CloudProjectListResponseSchema = lazyZodSchema(() =>
  z.looseObject({
    projects: z.array(CloudProjectViewSchema),
    canAdmin: z.boolean(),
    // Older control planes send none: one repository per project.
    features: z.array(z.string().max(64)).max(32).optional()
  })
)
export type CloudProjectListResponse = z.infer<typeof CloudProjectListResponseSchema>

export const CloudProjectDetailResponseSchema = lazyZodSchema(() =>
  z.looseObject({ project: CloudProjectViewSchema, canAdmin: z.boolean() })
)
export type CloudProjectDetailResponse = z.infer<typeof CloudProjectDetailResponseSchema>

export const CloudProjectResponseSchema = lazyZodSchema(() =>
  z.looseObject({ project: CloudProjectViewSchema })
)

export const CloudProjectDeletedResponseSchema = lazyZodSchema(() =>
  z.looseObject({ deleted: z.literal(true) })
)

const HasScopes = lazyZodSchema(() =>
  z.looseObject({
    project: z.boolean(),
    personal: z.boolean(),
    org: z.boolean(),
    repo: z.boolean(),
    thread: z.boolean().optional()
  })
)
const SourceScope = lazyZodSchema(() => z.enum(['thread', 'personal', 'project', 'repo', 'org']))

/** GET …/variables: names and which scopes hold a value, never a value. */
export const CloudProjectVariablesViewSchema = lazyZodSchema(() =>
  z.looseObject({
    canWrite: z.looseObject({ project: z.boolean(), personal: z.boolean(), thread: z.boolean() }),
    variables: z
      .array(
        z.looseObject({
          name: z.string().max(128),
          kind: z.enum(['env', 'agent_key']),
          stage: z.enum(CLOUD_PROJECT_SECRET_STAGES).nullable(),
          declared: z.boolean(),
          has: HasScopes,
          workspace: SourceScope.nullable(),
          build: SourceScope.nullable()
        })
      )
      .max(1000)
  })
)
export type CloudProjectVariablesView = z.infer<typeof CloudProjectVariablesViewSchema>
export type CloudProjectVariable = CloudProjectVariablesView['variables'][number]

export const CloudProjectVariableWrittenSchema = lazyZodSchema(() =>
  z.looseObject({
    variable: z.looseObject({
      name: z.string().max(128),
      scope: z.enum(CLOUD_PROJECT_VARIABLE_SCOPES),
      hasValue: z.literal(true),
      updatedAt: Millis
    })
  })
)
