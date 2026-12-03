import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
import { workflowId } from './workflow-contract'
import { WorkflowCommandDefinition } from './workflow-command-definition'

const scope = {
  projectId: workflowId,
  expectedRuntimeId: lazyZodSchema(() => z.string().min(1).max(256)),
  workspaceId: lazyZodSchema(() => z.string().min(1).max(4096)),
  workspaceInstanceId: lazyZodSchema(() => z.string().min(1).max(256))
}
const path = lazyZodSchema(() => z.string().min(1).max(4096))
export const commandScriptEditLimit = 16_000
const text = lazyZodSchema(() => z.string().min(1).max(commandScriptEditLimit))
const sha256 = WorkflowCommandDefinition.shape.program.shape.sha256

export const CommandPreparationInput = lazyZodSchema(() =>
  z.strictObject({
    ...scope,
    action: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('program'), path: path.optional() }),
      z.strictObject({ kind: z.literal('script'), path: path.optional() }),
      z.strictObject({ kind: z.literal('readScript'), path, sha256 }),
      z.strictObject({ kind: z.literal('writeScript'), path, text }),
      z.strictObject({ kind: z.literal('updateScript'), path, text, sha256 })
    ])
  })
)

export type CommandPreparationInput = z.infer<typeof CommandPreparationInput>
export type CommandFilePin = WorkflowCommandDefinition['program']
export type CommandPreparationResult =
  | { kind: 'pinned'; pin: CommandFilePin }
  | { kind: 'script'; pin: CommandFilePin; text: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'canceled' }
