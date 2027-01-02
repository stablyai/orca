import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
export const chatMoveCheckReason = lazyZodSchema(() =>
  z.enum([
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
    'files',
    'absent',
    'unreadable'
  ])
)
export const chatMoveReason = lazyZodSchema(() =>
  chatMoveCheckReason.or(z.enum(['busy', 'commands', 'agent', 'cancelled', 'account']))
)
export const chatMoveResultSchema = lazyZodSchema(() =>
  z.strictObject({
    result: z.enum(['failed', 'locked', 'moved', 'released']),
    reason: chatMoveReason.nullable(),
    direction: z.enum(['from', 'to']),
    working: z.boolean()
  })
)
const cutItemId = lazyZodSchema(() => z.string().min(1).max(2560))
export const ChatMoveCut = lazyZodSchema(() =>
  z.strictObject({
    work: z.object({ kind: z.enum(['turn', 'submission']), id: cutItemId }),
    latestUserItemId: cutItemId.nullable(),
    clientMessageId: z.string().min(1).max(512)
  })
)
export type ChatMoveCut = z.infer<typeof ChatMoveCut>
