import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ChatMoveCreateParams, ChatMovePackParams } from './chat-move-params'
import { AgentSessionExecutionOptionsSchema } from '../../agent-session/options/protocol/agent-session-execution-options'

const project = lazyZodSchema(() => z.string().min(1).max(4096))

export const ChatMoveCommits = lazyZodSchema(() =>
  z.array(z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)).max(1000)
)

const choices = lazyZodSchema(() =>
  z.strictObject({
    agent: ChatMoveCreateParams.shape.agent,
    /** What the project's own remote names, then its parent; empty without a project. */
    projects: z.array(project).max(2),
    /** The newest commits of the chat's branch. */
    commits: ChatMoveCommits,
    options: AgentSessionExecutionOptionsSchema.optional(),
    permissionMode: z.string().max(64).optional()
  })
)

export const ChatMoveCheckParams = lazyZodSchema(() =>
  z.union([
    ChatMovePackParams.extend({
      from: z.uuid().nullable(),
      to: z.uuid().nullable(),
      trial: z.boolean().optional()
    }),
    /** `trial` is what the other computer holds, which needs no packing. */
    ChatMovePackParams.extend({ installationId: z.uuid(), trial: ChatMoveCommits.optional() }),
    choices.extend({ installationId: z.uuid() })
  ])
)
export type ChatMoveCheckParams = z.infer<typeof ChatMoveCheckParams>

export const ChatMoveCheckReply = lazyZodSchema(() =>
  z.union([
    z.strictObject({
      reason: z.enum([
        'unsupported',
        'this-computer-first',
        'offline',
        'needs-update',
        'updating',
        'wrong-host',
        'task',
        'workers',
        'mail',
        'rewind',
        'command',
        'no-remote',
        'project-missing',
        'project-ambiguous',
        'not-installed',
        'signed-out',
        'merge',
        'rebase',
        'filter',
        'submodule',
        'changed',
        'size',
        'git-too-old',
        'invalid',
        'disk',
        'detached',
        'files'
      ])
    }),
    choices.extend({
      side: z.literal('source'),
      installationId: z.uuid(),
      working: z.boolean(),
      largeFiles: z.boolean(),
      cleared: z.boolean(),
      name: ChatMoveCreateParams.shape.name
    }),
    z.strictObject({
      side: z.literal('target'),
      installationId: z.uuid(),
      project: project.nullable(),
      held: ChatMoveCommits,
      repoId: z.string().nullable(),
      folder: z.string().nullable(),
      options: ChatMoveCreateParams.shape.options,
      automatic: z.boolean(),
      modelChanged: z.boolean()
    })
  ])
)
export type ChatMoveCheckReply = z.infer<typeof ChatMoveCheckReply>
export type ChatMoveCheckResult =
  | ChatMoveCheckReply
  | {
      source: Extract<ChatMoveCheckReply, { side: 'source' }>
      target: Extract<ChatMoveCheckReply, { side: 'target' }>
    }
