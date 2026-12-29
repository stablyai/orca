import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { ORCHESTRATION_PROGRESS_NOTE_MAX } from '../rpc-contract/orchestration/orchestration-params'

// What a paired server and the Orca that coordinates a Run on it exchange about that Run's workers
// (contract-b1-b3). The server owns the workers; these carry its facts home, in its order.

/** The coordinator's Run a call is about, and the conversation its queue items come home under. */
export const RemoteOwnedPeerRun = lazyZodSchema(() =>
  z.object({
    runId: z.string().min(1).max(256),
    conversationId: z.string().min(1).max(256),
    label: z.string().min(1).max(256),
    // Sender's coordinator-approvals switch was on; older receivers strip and ignore it.
    coordinatorApprovalsEnabled: z.boolean().optional()
  })
)
export type RemoteOwnedPeerRun = z.infer<typeof RemoteOwnedPeerRun>

export const REMOTE_OWNED_WIRE_VERSION = 1

const createHeader = () => ({
  v: z.literal(REMOTE_OWNED_WIRE_VERSION),
  id: z.string().min(1),
  homeRunId: z.string().min(1),
  peerRunId: z.string().min(1)
})

/** A final message filed in the peer Run's mailbox, with the Dispatch and Task its sender worked for. */
export const RemoteOwnedWorkerMail = lazyZodSchema(() =>
  z.object({
    ...createHeader(),
    message: z.object({
      from: z.string().min(1),
      type: z.enum([
        'status',
        'dispatch',
        'worker_done',
        'merge_ready',
        'escalation',
        'handoff',
        'decision_gate',
        'question'
      ]),
      subject: z.string(),
      body: z.string(),
      payload: z.string().nullable(),
      priority: z.enum(['normal', 'high', 'urgent']),
      threadId: z.string().nullable(),
      /** The message a reply answers; an older server omits it. */
      replyTo: z.string().nullable().optional()
    }),
    dispatchId: z
      .string()
      .regex(/^[A-Za-z0-9._-]{1,128}$/)
      .nullable(),
    taskId: z.string().min(1).nullable()
  })
)
export type RemoteOwnedWorkerMail = z.infer<typeof RemoteOwnedWorkerMail>

/** A peer-Run Dispatch, its worker or its Task changed state on the server, or the server's reset removed it. */
export const RemoteOwnedWorkerState = lazyZodSchema(() =>
  z.object({
    ...createHeader(),
    dispatch: z.object({
      id: z.string().regex(/^[A-Za-z0-9._-]{1,128}$/),
      taskId: z.string().min(1),
      status: z.enum(['pending', 'dispatched', 'completed', 'failed', 'circuit_broken']),
      workerState: z.string().min(1).nullable(),
      lastFailure: z.string().nullable(),
      agent: z.string().nullable(),
      // Absent from older servers. The workspace its worker runs in, and the server's Dispatch that
      // started it (a worker's own helper) or that it continues (a follow-up), so home places it.
      worktreeId: z.string().min(1).nullish(),
      creatorDispatchId: z.string().min(1).nullish(),
      followUpOf: z.string().min(1).nullish(),
      dispatchedAt: z.string().min(1).max(64).nullish(),
      completedAt: z.string().min(1).max(64).nullish()
    }),
    task: z.object({
      status: z.enum(['pending', 'ready', 'dispatched', 'completed', 'failed', 'blocked']),
      result: z.string().nullable(),
      verification: z
        .object({
          status: z.enum(['passed', 'failed']),
          exitCode: z.number().int().nullable(),
          outputTail: z.string().max(4096),
          failedChecks: z.number().int().nonnegative()
        })
        .nullish()
    }),
    /** The server's report owner settled this change through its unobserved-prompt correction. */
    correctedUnobservedPrompt: z.boolean(),
    removed: z.object({ reason: z.string().min(1) }).nullable(),
    // Older homes read the state snapshot and ignore this field.
    progress: z
      .object({
        note: z.string().max(ORCHESTRATION_PROGRESS_NOTE_MAX),
        updatedAt: z.string().min(1).max(64)
      })
      .optional()
  })
)
export type RemoteOwnedWorkerState = z.infer<typeof RemoteOwnedWorkerState>

export const REMOTE_OWNED_ITEM_KINDS = {
  worker_mail: RemoteOwnedWorkerMail,
  worker_state: RemoteOwnedWorkerState
} as const

/** Params of orchestration.peerRunCancel; the Run comes from the call's peer-Run envelope. */
export const PeerRunCancelParams = lazyZodSchema(() => z.object({}).strict())

/** Dispatches in the peer Run the server has not proven terminal after running the ordinary stop on each. */
export const PeerRunCancelResult = lazyZodSchema(() =>
  z.object({ remaining: z.number().int().nonnegative() })
)
