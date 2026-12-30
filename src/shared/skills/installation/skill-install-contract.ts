import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SkillInstallFailureSchema, type SkillInstallFailure } from './skill-install-failure'

export const SkillPackageIdentitySchema = lazyZodSchema(() =>
  z
    .object({
      packageId: z.string().min(1).max(128),
      versionId: z.string().min(1).max(128),
      packageDigest: z.string().regex(/^[a-f0-9]{64}$/),
      archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
      compressedBytes: z
        .number()
        .int()
        .positive()
        .max(40 * 1024 * 1024)
    })
    .strict()
)

const SkillInstallIngressSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('download-grant'),
        url: z.url(),
        expiresAt: z.iso.datetime({ offset: true })
      })
      .strict(),
    z.object({ kind: z.literal('staged-upload'), uploadId: z.string().min(1).max(128) }).strict(),
    z.object({ kind: z.literal('local-file'), path: z.string().min(1) }).strict()
  ])
)

const SkillNameSchema = lazyZodSchema(() => z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/))

export const SkillInstallDestinationSchema = lazyZodSchema(() =>
  z.discriminatedUnion('scope', [
    z
      .object({
        scope: z.literal('global'),
        environmentId: z.string().min(1).optional(),
        executionTarget: z
          .discriminatedUnion('kind', [
            z.object({ kind: z.literal('host') }).strict(),
            z.object({ kind: z.literal('wsl'), distro: z.string().min(1) }).strict(),
            z.object({ kind: z.literal('ssh'), connectionId: z.string().min(1).max(128) }).strict()
          ])
          .optional()
      })
      .strict(),
    z
      .object({
        scope: z.literal('workspace'),
        worktreeId: z.string().min(1).optional(),
        folderWorkspaceId: z.string().min(1).optional()
      })
      .strict()
      .refine((value) => Boolean(value.worktreeId) !== Boolean(value.folderWorkspaceId))
  ])
)

/** Agents the user picked. Absent means every detected agent. */
const SkillInstallProvidersSchema = lazyZodSchema(() => z.array(z.string().min(1).max(64)).max(64))

/** Digests the caller installed there before: files matching one are untouched and may be updated. */
export const KnownSkillDigestsSchema = lazyZodSchema(() =>
  z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(512)
)

export const SkillInstallRequestSchema = lazyZodSchema(() =>
  z
    .object({
      operationId: z.string().min(1).max(128),
      package: SkillPackageIdentitySchema,
      ingress: SkillInstallIngressSchema,
      destination: SkillInstallDestinationSchema,
      providers: SkillInstallProvidersSchema.optional(),
      conflictResolution: z
        .enum(['replace-unmodified', 'replace-and-discard-local', 'cancel'])
        .optional(),
      knownDigests: KnownSkillDigestsSchema.optional()
    })
    .strict()
)

export const SkillInstallPreviewRequestSchema = lazyZodSchema(() =>
  z
    .object({
      package: SkillPackageIdentitySchema,
      name: SkillNameSchema,
      destination: SkillInstallDestinationSchema,
      knownDigests: KnownSkillDigestsSchema.optional()
    })
    .strict()
)

export const SkillRemoveRequestSchema = lazyZodSchema(() =>
  z
    .object({
      operationId: z.string().min(1).max(128),
      name: SkillNameSchema,
      destination: SkillInstallDestinationSchema,
      conflictResolution: z.enum(['replace-and-discard-local', 'cancel']).optional()
    })
    .strict()
)

export type SkillInstallRequest = z.infer<typeof SkillInstallRequestSchema>
export type SkillInstallDestination = z.infer<typeof SkillInstallDestinationSchema>
export type SkillPackageIdentity = z.infer<typeof SkillPackageIdentitySchema>
export type SkillInstallPreviewRequest = z.infer<typeof SkillInstallPreviewRequestSchema>
export type SkillRemoveRequest = z.infer<typeof SkillRemoveRequestSchema>

export type SkillInstallPreview = {
  name: string
  packageDigest: string
  destinationIdentity: string
  currentState:
    | 'missing'
    | 'unchanged'
    | 'clean-update'
    | 'modified'
    | 'unowned'
    | 'external-link'
    | 'name-collision'
  providers: {
    provider: string
    topology: 'canonical-copy' | 'provider-alias' | 'independent-copy'
    state: 'ready' | 'missing' | 'conflict'
  }[]
}

export type ManagedSkillInstall = {
  name: string
  packageId: string
  versionId: string
  packageDigest: string
  bundleDigest?: string
  scope: 'global' | 'workspace'
  destinationIdentity: string
  destination: SkillInstallDestination
  providers?: string[]
  installedAt: string
  state: 'unchanged' | 'modified' | 'missing'
  /** Set when its WSL distro wasn't running, so `state` is as saved. Older clients ignore it. */
  unchecked?: { distro: string; stopped: boolean }
  /** Discovery ids of the managed copies; absent when they weren't read, as with `unchecked`. */
  discoveredSkillIds?: string[]
}

const ManagedSkillInstallSchema: z.ZodType<ManagedSkillInstall> = lazyZodSchema(() =>
  z.object({
    name: SkillNameSchema,
    packageId: z.string(),
    versionId: z.string(),
    packageDigest: z.string().regex(/^[a-f0-9]{64}$/),
    bundleDigest: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    scope: z.enum(['global', 'workspace']),
    destinationIdentity: z.string(),
    destination: SkillInstallDestinationSchema,
    providers: SkillInstallProvidersSchema.optional(),
    installedAt: z.string(),
    state: z.enum(['unchanged', 'modified', 'missing']),
    unchecked: z.object({ distro: z.string(), stopped: z.boolean() }).optional(),
    discoveredSkillIds: z.array(z.string()).max(64).optional()
  })
)

export const ManagedSkillInstallListSchema = lazyZodSchema(() =>
  z.array(ManagedSkillInstallSchema).max(2048)
)

export const SkillInstallPreviewSchema: z.ZodType<SkillInstallPreview> = lazyZodSchema(() =>
  z.object({
    name: SkillNameSchema,
    packageDigest: z.string().regex(/^[a-f0-9]{64}$/),
    destinationIdentity: z.string(),
    currentState: z.enum([
      'missing',
      'unchanged',
      'clean-update',
      'modified',
      'unowned',
      'external-link',
      'name-collision'
    ]),
    providers: z.array(
      z.object({
        provider: z.string(),
        topology: z.enum(['canonical-copy', 'provider-alias', 'independent-copy']),
        state: z.enum(['ready', 'missing', 'conflict'])
      })
    )
  })
)

export type SkillPlacementResult = {
  provider: string
  path: string
  topology: 'canonical-copy' | 'provider-alias' | 'independent-copy'
  status: 'installed' | 'unchanged' | 'removed' | 'skipped' | 'failed'
  errorCategory?: string
  failure?: SkillInstallFailure
}

export type SkillInstallResult = {
  operationId: string
  status:
    | 'installed'
    | 'updated'
    | 'unchanged'
    | 'removed'
    | 'conflict'
    | 'partial'
    | 'cancelled'
    | 'failed'
  name: string
  packageDigest: string
  canonicalPath?: string
  placements: SkillPlacementResult[]
  conflict?: {
    kind: 'modified' | 'unowned' | 'external-link' | 'name-collision'
    existingDigest?: string
  }
  errorCategory?: string
  failure?: SkillInstallFailure
}

export const SkillInstallResultSchema: z.ZodType<SkillInstallResult> = lazyZodSchema(() =>
  z.object({
    operationId: z.string(),
    status: z.enum([
      'installed',
      'updated',
      'unchanged',
      'removed',
      'conflict',
      'partial',
      'cancelled',
      'failed'
    ]),
    name: z.string(),
    packageDigest: z.string(),
    canonicalPath: z.string().optional(),
    placements: z.array(
      z.object({
        provider: z.string(),
        path: z.string(),
        topology: z.enum(['canonical-copy', 'provider-alias', 'independent-copy']),
        status: z.enum(['installed', 'unchanged', 'removed', 'skipped', 'failed']),
        errorCategory: z.string().optional(),
        failure: SkillInstallFailureSchema.optional()
      })
    ),
    conflict: z
      .object({
        kind: z.enum(['modified', 'unowned', 'external-link', 'name-collision']),
        existingDigest: z.string().optional()
      })
      .optional(),
    errorCategory: z.string().optional(),
    failure: SkillInstallFailureSchema.optional()
  })
)
