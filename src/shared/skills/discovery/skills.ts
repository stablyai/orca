import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { AgentType } from '../../agent-status/contracts/agent-status-types'
import type { ProjectExecutionRuntimeResolution } from '../../execution-host/project-execution-runtime'
import type { SkillSourceLabelCode } from '../../host-copy/host-copy'

export type SkillProvider = 'codex' | 'claude' | 'agent-skills'

export type SkillSourceKind = 'home' | 'repo' | 'bundled' | 'plugin'

export type DiscoveredSkill = {
  id: string
  name: string
  /** The file declares no name, so agents invoke the skill by its folder. */
  unnamed?: true
  /** Hash-verified bundled identity for an installation under a former name. */
  bundledName?: string
  description: string | null
  providers: SkillProvider[]
  sourceKind: SkillSourceKind
  sourceLabel: string
  /** Claude plugin namespace: Claude invokes the skill as `/<pluginName>:<folder>`. */
  pluginName?: string
  rootPath: string
  /** Retain co-owning roots during canonical-path dedup or symlinked skills lose agents. */
  rootPaths?: string[]
  /** Folder names OpenCode finds the skill under, links included. Absent on older hosts, or when every one is `name`. */
  skillFolders?: { rootPath: string; name: string }[]
  /** What the viewing agent invokes the skill by, when that is not `name`. */
  invocationName?: string
  directoryPath: string
  skillFilePath: string
  /** Every account's copy, this one included, when the row stands for several. */
  copies?: DiscoveredSkillCopy[]
  installed: boolean
  updatedAt: number | null
}

export type DiscoveredSkillCopy = Pick<
  DiscoveredSkill,
  'id' | 'directoryPath' | 'skillFilePath' | 'updatedAt'
> & {
  /** Every file as listed; equal for all copies of the row. Deleting refuses the row when one differs. */
  folderDigest?: string
}

export type SkillDiscoverySource = {
  id: string
  /** English; readers translate `labelCode` with `labelParams` when they know the code. */
  label: string
  labelCode?: SkillSourceLabelCode
  labelParams?: Record<string, string>
  path: string
  sourceKind: SkillSourceKind
  /** Claude plugin namespace for the skills under this root. */
  pluginName?: string
  providers: SkillProvider[]
  /** Agent that owns this root; null is the explicit shared-skills scope. */
  owner: AgentType | null
  /** A relocated owner home is read only by its owner, and the default one only by agents that
   *  read the owner's folders; absent means both. */
  readers?: 'owner' | 'borrowers'
  exists: boolean
  /** Unavailable means unanswered, so skills are unknown rather than absent. */
  skippedReason?: 'missing' | 'remote-repo' | 'unavailable'
}

export type SkillDiscoveryResult = {
  skills: DiscoveredSkill[]
  sources: SkillDiscoverySource[]
  scannedAt: number
}

export type SkillDiscoveryTarget = {
  runtime?: 'host' | 'wsl'
  wslDistro?: string | null
  /** Workspace path whose local .agents/.claude skill roots should be scanned. */
  cwd?: string | null
  /** Let the owning runtime resolve projectRuntime when a remote client cannot supply it. */
  worktreeId?: string | null
  projectRuntime?: ProjectExecutionRuntimeResolution
  /** Bypass shared scans after known disk changes; old hosts ignore this and scan normally. */
  refresh?: boolean
  /** Optional inventory filter for callers that only need known installed skills. */
  names?: string[]
  sourceKinds?: SkillSourceKind[]
  /** Filter discovered skills to those visible to this native-chat agent (used with `compact`). */
  agent?: AgentType
  /** Opt into the bounded, deduplicated mobile composer wire shape (`skills.discover-compact.v1`). */
  compact?: boolean
  /** Revalidate a held compact snapshot; host answers `{ unchanged: true, snapshotId }` when equal. */
  afterSnapshotId?: string | null
}

const ResolvedProjectRuntimeSchema = lazyZodSchema(() =>
  z.object({
    status: z.literal('resolved'),
    runtime: z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('local-host'),
        hostPlatform: z.string(),
        projectId: z.string(),
        reason: z.literal('non-windows'),
        cacheKey: z.string()
      }),
      z.object({
        kind: z.literal('windows-host'),
        hostPlatform: z.literal('win32'),
        projectId: z.string(),
        reason: z.enum(['project-override', 'global-default', 'migration-fallback']),
        cacheKey: z.string()
      }),
      z.object({
        kind: z.literal('wsl'),
        hostPlatform: z.literal('wsl'),
        projectId: z.string(),
        distro: z.string(),
        reason: z.enum(['project-override', 'global-default']),
        cacheKey: z.string()
      })
    ])
  })
)

const RepairProjectRuntimeSchema = lazyZodSchema(() =>
  z.object({
    status: z.literal('repair-required'),
    repair: z.object({
      projectId: z.string(),
      preferredRuntime: z.object({ kind: z.literal('wsl'), distro: z.string().nullable() }),
      reason: z.enum(['wsl-unavailable', 'wsl-distro-required', 'wsl-distro-missing']),
      source: z.enum(['project-override', 'global-default']),
      cacheKey: z.string()
    })
  })
)

/** Both desktop IPC and runtime RPC parse the complete discovery target here. */
export const SkillDiscoveryTargetSchema: z.ZodType<SkillDiscoveryTarget> = lazyZodSchema(() =>
  z.object({
    runtime: z.enum(['host', 'wsl']).optional(),
    wslDistro: z.string().nullable().optional(),
    cwd: z.string().nullable().optional(),
    worktreeId: z.string().nullable().optional(),
    projectRuntime: z
      .discriminatedUnion('status', [ResolvedProjectRuntimeSchema, RepairProjectRuntimeSchema])
      .optional(),
    refresh: z.boolean().optional(),
    names: z.array(z.string().trim().min(1).max(200)).max(100).optional(),
    sourceKinds: z
      .array(z.enum(['home', 'repo', 'bundled', 'plugin']))
      .max(4)
      .optional(),
    agent: z.string().trim().min(1).max(128).optional(),
    compact: z.boolean().optional(),
    afterSnapshotId: z.string().min(1).max(128).nullable().optional()
  })
)

export type SkillFrontmatterSummary = {
  name: string | null
  nameFromHeading?: true
  description: string | null
}

export type SkillFilePreview = {
  files?: string[]
  limited?: boolean
  content: string | null
}
