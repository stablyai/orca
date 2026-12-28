import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { StatusBarItem as StatusBarItemId } from '../../ui-chrome/ui-chrome-types'

const STATUS_BAR_ITEM_VALUES = [
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'opencode-go',
  'kimi',
  'minimax',
  'grok',
  'cursor',
  'copilot',
  'zcode',
  'muse',
  'deepseek',
  'mistral-vibe',
  'ssh',
  'resource-usage',
  'ports',
  'git-blame'
] as const satisfies readonly StatusBarItemId[]

type MissingStatusBarItem = Exclude<StatusBarItemId, (typeof STATUS_BAR_ITEM_VALUES)[number]>
const _assertAllStatusBarItemsKnown: MissingStatusBarItem extends never ? true : never = true
void _assertAllStatusBarItemsKnown

const KNOWN_STATUS_BAR_ITEM_SET: ReadonlySet<string> = new Set(STATUS_BAR_ITEM_VALUES)

const StatusBarUsageFormat = lazyZodSchema(() =>
  z.object({
    template: z.string(),
    byProvider: z
      .object({
        claude: z.string().optional(),
        codex: z.string().optional(),
        gemini: z.string().optional(),
        'opencode-go': z.string().optional(),
        kimi: z.string().optional(),
        minimax: z.string().optional(),
        grok: z.string().optional(),
        antigravity: z.string().optional(),
        cursor: z.string().optional(),
        copilot: z.string().optional(),
        zcode: z.string().optional(),
        muse: z.string().optional(),
        deepseek: z.string().optional(),
        'mistral-vibe': z.string().optional()
      })
      .optional()
  })
)

const StatusBarUsageWindowOverrides = lazyZodSchema(() =>
  z.object({
    claude: z.string().max(200).optional(),
    codex: z.string().max(200).optional(),
    gemini: z.string().max(200).optional(),
    'opencode-go': z.string().max(200).optional(),
    kimi: z.string().max(200).optional(),
    minimax: z.string().max(200).optional(),
    grok: z.string().max(200).optional(),
    antigravity: z.string().max(200).optional(),
    cursor: z.string().max(200).optional(),
    copilot: z.string().max(200).optional(),
    zcode: z.string().max(200).optional(),
    muse: z.string().max(200).optional(),
    deepseek: z.string().max(200).optional(),
    'mistral-vibe': z.string().max(200).optional()
  })
)

const StatusBarUsageWindowOverridesPatch = lazyZodSchema(() =>
  z.record(z.string(), z.string().max(200).nullable())
)

const OptionalBoolean = lazyZodSchema(() => z.boolean().optional())

export const ClientUiStatusBarFields = {
  // Drop unknown future item ids element-by-element so newer viewers' toggles on known items still persist,
  // while leaving an all-unknown non-empty list omitted instead of wiping the host's status bar.
  statusBarItems: lazyZodSchema(() =>
    z
      .array(z.string())
      .transform((items) => {
        const known = items.filter((item): item is StatusBarItemId =>
          KNOWN_STATUS_BAR_ITEM_SET.has(item)
        )
        return items.length === 0 || known.length > 0 ? known : undefined
      })
      .optional()
  ),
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
  _museStatusBarDefaultAdded: OptionalBoolean,
  _deepseekStatusBarDefaultAdded: OptionalBoolean,
  _mistralVibeStatusBarDefaultAdded: OptionalBoolean,
  _gitBlameStatusBarDefaultAdded: OptionalBoolean,
  statusBarVisible: OptionalBoolean,
  usagePercentageDisplay: lazyZodSchema(() => z.enum(['used', 'remaining']).optional()),
  statusBarUsageMode: lazyZodSchema(() => z.enum(['verbose', 'compact']).optional()),
  statusBarUsageFormat: lazyZodSchema(() => StatusBarUsageFormat.optional()),
  statusBarUsageWindowOverrides: lazyZodSchema(() => StatusBarUsageWindowOverrides.optional()),
  statusBarUsageWindowOverridesPatch: lazyZodSchema(() =>
    StatusBarUsageWindowOverridesPatch.optional()
  )
}
