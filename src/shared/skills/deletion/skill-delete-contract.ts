import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { SkillDiscoveryTargetSchema } from '../discovery/skills'

/** Reason codes let clients localize remote results and group skips. */
export const SKILL_DELETE_BLOCK_REASONS = [
  'bundled',
  'plugin',
  'unowned',
  'missing',
  'stale'
] as const
export type SkillDeleteBlockReason = (typeof SKILL_DELETE_BLOCK_REASONS)[number]

export const SKILL_DELETE_PLACEMENT_KINDS = ['canonical', 'alias-dir', 'alias-file'] as const
export type SkillDeletePlacementKind = (typeof SKILL_DELETE_PLACEMENT_KINDS)[number]

export const SKILL_DELETE_STATUSES = ['deleted', 'skipped', 'partial', 'failed', 'busy'] as const
export type SkillDeleteStatus = (typeof SKILL_DELETE_STATUSES)[number]

/** One UI page is the largest offered selection. */
export const MAX_SKILL_DELETE_BATCH = 512
/** A selected row can stand for one copy per signed-in Claude account. */
const MAX_SKILL_DELETE_COPIES = MAX_SKILL_DELETE_BATCH * 8

const SkillPathSchema = lazyZodSchema(() => z.string().min(1).max(4096))

const SkillDeleteTargetSkillSchema = lazyZodSchema(() =>
  z
    .object({
      /** Use DiscoveredSkill.id; paths may have changed since the scan. */
      id: z.string().min(1).max(128),
      directoryPath: SkillPathSchema,
      skillFilePath: SkillPathSchema,
      name: z.string().min(1).max(256),
      /** `stat(skillFilePath).mtimeMs` as displayed; null fails the guard closed. */
      updatedAt: z.number().nullable(),
      /** Sent only for a row's copies, so hosts that never list copies never see it; equal digests are one row. */
      folderDigest: z.string().min(1).max(128).optional()
    })
    .strict()
)

/** Strict so old hosts reject unknown delete-affecting fields instead of silently ignoring them. */
export const SkillDeleteRequestSchema = lazyZodSchema(() =>
  z
    .object({
      operationId: z.string().min(1).max(128),
      // Preserve the scan’s target exactly, including absence.
      target: SkillDiscoveryTargetSchema.optional(),
      skills: z.array(SkillDeleteTargetSkillSchema).min(1).max(MAX_SKILL_DELETE_COPIES)
    })
    .strict()
)

export type SkillDeleteRequest = z.infer<typeof SkillDeleteRequestSchema>
export type SkillDeleteTargetSkill = z.infer<typeof SkillDeleteTargetSkillSchema>

export type SkillDeletePlacement = {
  path: string
  kind: SkillDeletePlacementKind
  rootLabel: string
}

export type SkillDeletePlanEntry = {
  id: string
  name: string
  /** Realpath of skillFilePath, not the deletion lock key (see delete service). */
  canonicalPath: string
  placements: SkillDeletePlacement[]
  blocked?: SkillDeleteBlockReason
}

export type SkillDeletePlan = {
  operationId: string
  skills: SkillDeletePlanEntry[]
}

export type SkillDeleteResultEntry = {
  id: string
  name: string
  status: SkillDeleteStatus
  /** Present when status is 'skipped'; same vocabulary as the plan. */
  blocked?: SkillDeleteBlockReason
  removedPaths: string[]
  /** Present when status is 'partial'. */
  stagedPaths?: string[]
}

export type SkillDeleteResult = {
  operationId: string
  skills: SkillDeleteResultEntry[]
}
