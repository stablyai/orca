import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const StatusBarItem = lazyZodSchema(() =>
  z.enum([
    'claude',
    'codex',
    'antigravity',
    'opencode-go',
    'kimi',
    'minimax',
    'grok',
    'cursor',
    'copilot',
    'zcode',
    'muse',
    'command-code',
    'deepseek',
    'ssh',
    'resource-usage',
    'ports',
    'git-blame'
  ])
)

// Older clients still list the removed Gemini CLI usage item; drop it instead of rejecting their list.
export const StatusBarItems = lazyZodSchema(() =>
  z
    .array(z.union([StatusBarItem, z.literal('gemini')]))
    .transform((items) =>
      items.filter((item): item is z.infer<typeof StatusBarItem> => item !== 'gemini')
    )
)

const StatusBarUsageFormat = lazyZodSchema(() =>
  z.object({
    template: z.string(),
    byProvider: z
      .object({
        claude: z.string().optional(),
        codex: z.string().optional(),
        'opencode-go': z.string().optional(),
        kimi: z.string().optional(),
        minimax: z.string().optional(),
        grok: z.string().optional(),
        antigravity: z.string().optional(),
        cursor: z.string().optional(),
        copilot: z.string().optional(),
        zcode: z.string().optional(),
        muse: z.string().optional(),
        'command-code': z.string().optional(),
        deepseek: z.string().optional()
      })
      .optional()
  })
)

const OptionalBoolean = lazyZodSchema(() => z.boolean().optional())

export const ClientUiStatusBarFields = {
  statusBarItems: lazyZodSchema(() => StatusBarItems.optional()),
  _portsStatusBarDefaultAdded: OptionalBoolean,
  _kimiStatusBarDefaultAdded: OptionalBoolean,
  _minimaxStatusBarDefaultAdded: OptionalBoolean,
  // Legacy flag from before PR #50137; older clients still send it.
  _antigravityStatusBarDefaultAdded: OptionalBoolean,
  _antigravityStatusBarDefaultRestored: OptionalBoolean,
  _grokStatusBarDefaultAdded: OptionalBoolean,
  _cursorStatusBarDefaultAdded: OptionalBoolean,
  _copilotStatusBarDefaultAdded: OptionalBoolean,
  _zcodeStatusBarDefaultAdded: OptionalBoolean,
  _commandCodeStatusBarDefaultAdded: OptionalBoolean,
  _museStatusBarDefaultAdded: OptionalBoolean,
  _deepseekStatusBarDefaultAdded: OptionalBoolean,
  _gitBlameStatusBarDefaultAdded: OptionalBoolean,
  statusBarVisible: OptionalBoolean,
  usagePercentageDisplay: lazyZodSchema(() => z.enum(['used', 'remaining']).optional()),
  statusBarUsageMode: lazyZodSchema(() => z.enum(['verbose', 'compact']).optional()),
  statusBarUsageFormat: lazyZodSchema(() => StatusBarUsageFormat.optional())
}
