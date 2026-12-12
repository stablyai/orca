import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  MAX_SEND_FILES_PATHS,
  WORKER_TRANSFER_KINDS,
  WORKER_TRANSFER_MAX_BYTES_LIMIT
} from '../../orchestration/transfer/worker-transfer-contract'

const Id = () => z.string().min(1).max(128)
const Sha = () => z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/)
const MaxBytes = () => z.number().int().min(1).max(WORKER_TRANSFER_MAX_BYTES_LIMIT).optional()

/** `share`: a worker's commits (with --include-uncommitted also its uncommitted work) to another
 *  worker or host. Without --to, an attached reviewer's or tester's commits go back to its worker. */
export const WorkerShareParams = lazyZodSchema(() =>
  z
    .object({
      dispatch: Id(),
      to: z.string().min(1).max(512).optional(),
      includeUncommitted: z.boolean().optional(),
      /** Check out a detached review worktree on the target (default for a host target). */
      review: z.boolean().optional(),
      maxBytes: MaxBytes(),
      from: z.string().min(1).max(512).optional()
    })
    .strict()
)

export const WorkerSendFilesParams = lazyZodSchema(() =>
  z
    .object({
      to: z.string().min(1).max(512),
      /** The worker whose worktree the paths are in; the caller's own Dispatch by default. */
      dispatch: Id().optional(),
      paths: z.array(z.string().min(1).max(4096)).min(1).max(MAX_SEND_FILES_PATHS),
      maxBytes: MaxBytes(),
      from: z.string().min(1).max(512).optional()
    })
    .strict()
)

export const WorkerTransferListParams = lazyZodSchema(() =>
  z.object({ dispatch: Id(), limit: z.number().int().min(1).max(200).optional() }).strict()
)

// The host steps the coordinator calls on a source or target host (here or a paired server).

const TransferId = () => z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)

export const WorkerTransferBasesParams = lazyZodSchema(() =>
  z.object({ dispatch: Id(), since: Sha().nullable().optional() }).strict()
)

export const WorkerTransferHavesParams = lazyZodSchema(() =>
  z
    .object({
      dispatch: Id().nullable(),
      commits: z.array(Sha()).max(16),
      /** A move's target project: answer for its repository, fetching from its remotes first. */
      repo: z.string().min(1).optional()
    })
    .strict()
)

export const WorkerTransferPackParams = lazyZodSchema(() =>
  z
    .object({
      transferId: TransferId(),
      dispatch: Id(),
      kind: z.enum(WORKER_TRANSFER_KINDS),
      basis: z.array(Sha()).max(16).optional(),
      includeUncommitted: z.boolean().optional(),
      /** Send the tip even when the target holds it (a review needs it named in the bundle). */
      resend: z.boolean().optional(),
      paths: z.array(z.string().min(1).max(4096)).max(MAX_SEND_FILES_PATHS).optional(),
      maxBytes: z.number().int().min(1).max(WORKER_TRANSFER_MAX_BYTES_LIMIT)
    })
    .strict()
)

export const WorkerTransferReadParams = lazyZodSchema(() =>
  z.object({ transferId: TransferId(), offset: z.number().int().min(0) }).strict()
)

export const WorkerTransferReceiveParams = lazyZodSchema(() =>
  z
    .object({
      transferId: TransferId(),
      bytes: z.number().int().min(1).max(WORKER_TRANSFER_MAX_BYTES_LIMIT),
      sha256: z.string().regex(/^[0-9a-f]{64}$/)
    })
    .strict()
)

export const WorkerTransferChunkParams = lazyZodSchema(() =>
  z
    .object({
      transferId: TransferId(),
      offset: z.number().int().min(0),
      contentBase64: z
        .string()
        .min(1)
        .max(1024 * 1024)
    })
    .strict()
)

export const WorkerTransferApplyParams = lazyZodSchema(() =>
  z
    .object({
      transferId: TransferId(),
      /** The source's pack ID, which names the bundle's ref. */
      packId: TransferId(),
      kind: z.enum(WORKER_TRANSFER_KINDS),
      /** The target worker on this host; null lands it in this host's transfer store. */
      dispatch: Id().nullable(),
      fromDispatch: Id(),
      fromName: z.string().min(1).max(256),
      seq: z.number().int().min(1),
      tip: Sha().nullable(),
      files: z.array(z.string().min(1).max(4096)).max(100_000),
      review: z.boolean(),
      reviewName: z.string().min(1).max(256).optional(),
      mail: z.object({ subject: z.string().max(512), body: z.string().max(16_384) }).optional()
    })
    .strict()
)

export const WorkerTransferDiscardParams = lazyZodSchema(() =>
  z.object({ transferId: TransferId() }).strict()
)

/** A transfer the coordinator ran, recorded also on a host one of its workers runs on, so that
 *  worker's own `transfers` lists it. `dispatch` is that worker. */
export const WorkerTransferNoteParams = lazyZodSchema(() =>
  z
    .object({
      dispatch: Id(),
      transfer: z
        .object({
          id: z.string().min(1).max(128),
          kind: z.enum(WORKER_TRANSFER_KINDS),
          fromDispatchId: Id(),
          toDispatchId: Id().nullable(),
          targetKey: z.string().min(1).max(512),
          fromHost: z.string().min(1).max(256),
          toHost: z.string().min(1).max(256),
          seq: z.number().int().min(1),
          ref: z.string().max(512).nullable(),
          tip: Sha().nullable(),
          commitCount: z.number().int().min(0),
          files: z.array(z.string().min(1).max(4096)).max(100_000),
          inbox: z.string().max(4096).nullable(),
          reviewWorkspaceId: z.string().max(256).nullable(),
          bytes: z.number().int().min(0),
          createdAt: z.iso.datetime()
        })
        .strict()
    })
    .strict()
)
