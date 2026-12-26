import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** `worker-move`: on the coordinator, move a worker to `to` (a paired server, or `here`). */
export const WorkerMoveParams = lazyZodSchema(() =>
  z.object({
    dispatch: z.string().min(1),
    /** A paired server's name or id, or `here`. */
    to: z.string().min(1),
    /** The moving coordinator. Only a person in Orca may leave it out: the chat's dock moves as its Run's coordinator. */
    from: z.string().min(1).optional(),
    /** The project on the target; defaults to the one the worker was started with. */
    repo: z.string().min(1).optional(),
    force: z.boolean().optional(),
    /** Its host is gone: resume from the newest archived turn without sealing it there. */
    lost: z.boolean().optional()
  })
)

/** The source half of a move, on the host that runs the worker. */
export const SessionArchiveSealParams = lazyZodSchema(() =>
  z.object({
    dispatch: z.string().min(1),
    generation: z.number().int().nonnegative(),
    /** Seal a worker in a turn: the turn is cut, and the agent resumes from where it stopped. */
    force: z.boolean().optional(),
    /** Commits the target confirmed it holds; the bundle leaves them out. Absent: cut at the base. */
    basis: z
      .array(z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/))
      .max(16)
      .optional(),
    /** The target's OS (`process.platform`); paths its checkout refuses keep the worker here. */
    targetOs: z.string().min(1).max(32).optional()
  })
)

/** The home moved the worker's Task on: fence and stop the copy on this host. */
export const SessionArchiveSupersedeParams = lazyZodSchema(() =>
  z.object({ dispatch: z.string().min(1), generation: z.number().int().nonnegative() })
)

// Built inside each schema's factory, so nothing is constructed at module load.
const archiveRef = () => ({
  taskId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  dispatchId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
})

/** The newest whole archived turn of a Dispatch on this host, and the archive root it is in. */
export const SessionArchiveDescribeParams = lazyZodSchema(() => z.object(archiveRef()))

export const SessionArchiveReadParams = lazyZodSchema(() =>
  z.object({
    ...archiveRef(),
    turn: z.number().int().nonnegative(),
    path: z.string().min(1).max(512),
    offset: z.number().int().nonnegative()
  })
)

/** Declares the whole turn up front: its manifest names every file and size the import may hold. */
export const SessionArchiveImportBeginParams = lazyZodSchema(() =>
  z.object({ ...archiveRef(), manifest: z.unknown() })
)

export const SessionArchiveImportAbortParams = lazyZodSchema(() =>
  z.object({ ...archiveRef(), importId: z.uuid() })
)

export const SessionArchiveImportChunkParams = lazyZodSchema(() =>
  z.object({
    ...archiveRef(),
    importId: z.uuid(),
    path: z.string().min(1).max(512),
    offset: z.number().int().nonnegative(),
    contentBase64: z.string().max(720 * 1024)
  })
)

export const SessionArchiveImportCommitParams = lazyZodSchema(() =>
  z.object({ ...archiveRef(), importId: z.uuid(), manifest: z.unknown() })
)

/** Where a worker can move (this computer and every paired server) and the pools it can start in.
 *  forStart: with the worker fleet off, answer this computer alone instead of refusing. */
export const WorkerMoveTargetsParams = lazyZodSchema(() =>
  z.object({ forStart: z.boolean().optional() })
)

/** `worker-move --cancel`: drop the move queued for a worker's turn end. */
export const WorkerMoveCancelParams = lazyZodSchema(() =>
  z.object({ dispatch: z.string().min(1), from: z.string().min(1) })
)

/** A person starts a worker from a chat's Workers list, as that chat: on this computer, or where
 *  `on` places it (`--on <host>|any|pool=<name>`). */
export const ChatWorkerStartParams = lazyZodSchema(() =>
  z.object({
    /** The coordinator chat's `orca_session_id:` address. */
    chat: z.string().min(1).max(256),
    spec: z.string().trim().min(1).max(20_000),
    on: z.string().min(1).max(256).optional(),
    agent: z.string().min(1).max(64).optional(),
    /** Older clients' `on: pool=<name>`. */
    pool: z.string().min(1).max(128).optional()
  })
)
