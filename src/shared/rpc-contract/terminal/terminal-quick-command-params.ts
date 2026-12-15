import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  MAX_QUICK_COMMAND_ID_LENGTH,
  MAX_QUICK_COMMAND_LABEL_LENGTH,
  MAX_QUICK_COMMAND_REPO_ID_LENGTH,
  MAX_QUICK_COMMAND_TERMINAL_TEXT_LENGTH,
  normalizeTerminalQuickCommands,
  supportsTerminalAgentQuickCommand
} from '../../terminal/quick-commands/terminal-quick-commands'
import type { TerminalQuickCommand } from '../../terminal/quick-commands/terminal-quick-command-types'

export const TerminalQuickCommandScopeUpdate = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('global') }).strict(),
    z
      .object({
        type: z.literal('repo'),
        repoId: z.string().max(MAX_QUICK_COMMAND_REPO_ID_LENGTH)
      })
      .strict()
  ])
)

export const TerminalQuickCommandUpdateItem = lazyZodSchema(() =>
  z.union([
    z
      .object({
        id: z.string().max(MAX_QUICK_COMMAND_ID_LENGTH),
        label: z.string().max(MAX_QUICK_COMMAND_LABEL_LENGTH),
        action: z.literal('terminal-command').optional(),
        command: z.string().max(MAX_QUICK_COMMAND_TERMINAL_TEXT_LENGTH),
        appendEnter: z.boolean(),
        scope: TerminalQuickCommandScopeUpdate.optional()
      })
      .strict(),
    z
      .object({
        id: z.string().max(MAX_QUICK_COMMAND_ID_LENGTH),
        label: z.string().max(MAX_QUICK_COMMAND_LABEL_LENGTH),
        action: z.literal('agent-prompt'),
        agent: z.custom(supportsTerminalAgentQuickCommand, {
          message: 'Agent does not support prompt commands'
        }),
        // Bounded where every save lands (main's settings update), with the reason in its refusal.
        prompt: z.string(),
        model: z.string().max(512).optional(),
        effort: z.string().max(512).optional(),
        scope: TerminalQuickCommandScopeUpdate.optional()
      })
      .strict()
  ])
)

export const TerminalQuickCommandsUpdate = lazyZodSchema(() =>
  z
    .object({
      // Mutate host-side to preserve unrelated desktop/mobile edits and avoid resending multi-megabyte lists.
      mutation: z.union([
        z
          .object({
            type: z.literal('upsert'),
            command: TerminalQuickCommandUpdateItem.transform(
              (value) => normalizeTerminalQuickCommands([value])[0]
            ).pipe(
              z.custom<TerminalQuickCommand>((value) => value !== undefined, {
                message: 'Quick command cannot be normalized'
              })
            )
          })
          .strict(),
        z
          .object({
            type: z.literal('delete'),
            id: z.string().min(1).max(MAX_QUICK_COMMAND_ID_LENGTH)
          })
          .strict()
      ])
    })
    .strict()
)
