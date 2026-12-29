import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const key = lazyZodSchema(() => z.string().regex(/^[a-f0-9]{32}$/))
export const ChatMovePlan = lazyZodSchema(() =>
  z
    .object({ to: z.string().trim().min(1).max(256), workspaceId: z.string().max(8192).optional() })
    .strict()
)
export const ChatMoveRequest = lazyZodSchema(() =>
  ChatMovePlan.extend({
    selection: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('chat'), id: z.string().min(1).max(256), target: key }).strict(),
      z.object({ kind: z.literal('workspace'), id: key, target: key }).strict(),
      z
        .object({
          kind: z.literal('all'),
          mapping: z
            .array(z.object({ from: key, to: key }).strict())
            .min(1)
            .max(2048)
        })
        .strict()
    ]),
    expectedIds: z.array(z.string().min(1).max(256)).max(50000).optional(),
    archiveLocal: z.boolean().optional()
  }).strict()
)
export const ChatMoveImport = lazyZodSchema(() =>
  z.object({ source: z.uuid(), raw: z.string().max(8388608) }).strict()
)
export const ChatMoveReceipt = lazyZodSchema(() =>
  z.object({ sessionId: z.uuid(), workspace: key }).strict()
)
export type ChatMoveRequest = z.infer<typeof ChatMoveRequest>
export type ChatMoveReceipt = z.infer<typeof ChatMoveReceipt>
export type MoveWorkspace = { key: string; label: string; kind: 'worktree' | 'folder' }
export type MoveChat = {
  id: string
  workspace: string
  title: string
  archived: boolean
  agent: string
}
export type MovePlan = {
  current?: string
  workspaces: MoveWorkspace[]
  destinations: MoveWorkspace[]
  chats: MoveChat[]
}
export type MoveResult = {
  id: string
  workspace: string
  receipt?: ChatMoveReceipt
  error?: string
}
