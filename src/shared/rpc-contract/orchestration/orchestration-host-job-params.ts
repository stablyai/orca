import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WORK_WEIGHTS } from '../../orchestration/hosts/host-registry-contract'

export const JobStartParams = lazyZodSchema(() =>
  z
    .object({
      on: z.string().min(1).max(512).optional(),
      worktree: z.string().min(1).max(4096).optional(),
      /** Run in this worker's worktree on its host, as a tester (read-only git); in place of --on
       *  and --worktree. */
      with: z.string().min(1).max(128).optional(),
      command: z.string().min(1).max(8192),
      weight: z.enum(WORK_WEIGHTS).optional(),
      repo: z.string().min(1).max(4096).optional(),
      queueMs: z.number().int().min(0).max(600_000).optional(),
      request: z.string().min(1).max(128),
      from: z.string().min(1).max(512).optional()
    })
    .strict()
    .refine((p) => (p.with ? !p.on && !p.worktree : !!p.on && !!p.worktree), {
      message: 'job-start takes --with <dispatch>, or --on and --worktree'
    })
)

export const JobShowParams = lazyZodSchema(() =>
  z
    .object({
      job: z.string().min(1).max(64),
      waitMs: z.number().int().min(0).max(600_000).optional(),
      lines: z.number().int().min(1).max(5000).optional()
    })
    .strict()
)

export const JobListParams = lazyZodSchema(() =>
  z.object({ limit: z.number().int().min(1).max(100).optional() }).strict()
)
