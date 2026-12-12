import { z } from 'zod'
import { isPluginUiLanguage, normalizeUiLanguage } from '../i18n/ui-language'
import { TERMINAL_THEME_CATALOG } from '../terminal-themes/terminal-theme-catalog'
import { TERMINAL_COLOR_KEYS } from '../terminal-themes/terminal-custom-themes'
import { APP_ICON_OPTIONS } from '../app-lifecycle/identity/app-icon'
import { TASK_PROVIDERS } from '../work-items/task-providers'
import { GIT_DIFF_ENCODINGS } from '../git/diff/git-diff-encoding'
import { WORKTREE_CARD_PROPERTIES } from '../worktree/row-display/card-properties'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../agent-launch/catalog/tui-agent-selection'
import { SOURCE_CONTROL_TEXT_ACTION_IDS } from '../source-control/ai/recipes/source-control-ai-actions'
import type { SettingsSyncCategory } from './settings-sync-types'
import { buildPortableGlobalSettingRules } from './settings-sync-global-rules'

export const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
export const APP_ICON_IDS = new Set<string>(APP_ICON_OPTIONS.map((o) => o.id))
export const TASK_PROVIDER_IDS = new Set<string>(TASK_PROVIDERS)
export const GIT_DIFF_ENCODING_IDS = new Set<string>(GIT_DIFF_ENCODINGS)
export const WORKTREE_CARD_PROP_IDS = new Set<string>(WORKTREE_CARD_PROPERTIES)
export const TUI_AGENT_IDS = new Set<string>(TUI_AGENT_AUTO_PICK_ORDER)
export const BUILTIN_TERMINAL_THEME_IDS = new Set<string>(Object.keys(TERMINAL_THEME_CATALOG))
export const TERMINAL_COLOR_KEY_SET = new Set<string>(TERMINAL_COLOR_KEYS)
export const AI_TEXT_OPERATION_SET = new Set<string>(SOURCE_CONTROL_TEXT_ACTION_IDS)

export const MAX_KEYBINDINGS_PER_BUCKET = 256
export const MAX_CUSTOM_THEMES = 200
export const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/

export const BUILTIN_NOTIFICATION_SOUNDS = [
  'beep',
  'blip',
  'blop',
  'bong',
  'clack',
  'ding',
  'none',
  'sonar',
  'system',
  'thump',
  'two-tone'
] as const

export const BUILTIN_NOTIFICATION_SOUND_SET = new Set<string>(BUILTIN_NOTIFICATION_SOUNDS)

export const PORTABLE_NOTIFICATION_KEYS = [
  'enabled',
  'agentTaskComplete',
  'agentNeedsInput',
  'terminalBell',
  'suppressWhenFocused',
  'customSoundId',
  'customSoundVolume'
] as const

export const PORTABLE_VOICE_KEYS = [
  'enabled',
  'dictationLanguage',
  'dictationMode',
  'dictationHoldToRecord',
  'removeFillerWords',
  'terminalConfirmBeforeInsert',
  'unloadModelAfterMinutes',
  'stopAfterSilenceSeconds',
  'dictationTerms',
  'dictationRepoNameHint',
  'aiCleanup',
  'aiCleanupInstructions',
  'dictationCorrectionWord'
] as const

export const OPTIONAL_CLEARABLE_VOICE_KEYS = new Set<string>([
  'stopAfterSilenceSeconds',
  'dictationTerms',
  'dictationRepoNameHint',
  'aiCleanup',
  'aiCleanupInstructions',
  'dictationCorrectionWord'
])

// Optional GlobalSettings keys where `undefined` means "automatic / no override".
export const CLEARABLE_GLOBAL_SETTING_KEYS = new Set<string>([
  'leftSidebarTintColor',
  'leftSidebarTintOpacity',
  'terminalBackgroundOpacity',
  'terminalMinimumContrastRatio',
  'terminalPaddingX',
  'terminalPaddingY',
  'terminalCursorOpacity',
  'terminalColorOverrides',
  'terminalColorOverridesLight'
])

export const PORTABLE_UI_SETTING_KEYS = [
  'statusBarVisible',
  'usagePercentageDisplay',
  'statusBarUsageMode',
  'worktreeCardProperties',
  'showAgentModels',
  'agentActivityDisplayMode',
  'activityBarPosition',
  'groupBy',
  'sortBy',
  'projectOrderBy',
  'sidebarProjectsFirst',
  'hideSleepingWorkspaces',
  'hideDefaultBranchWorkspace',
  'alwaysShowDefaultBranchWorkspace',
  'petVisible',
  'petSize',
  'browserDefaultSearchEngine'
] as const

export type SettingRule = {
  readonly category: SettingsSyncCategory
  readonly schema: z.ZodTypeAny
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function readOwnField(target: object, key: string): unknown {
  if (!Object.hasOwn(target, key)) {
    return undefined
  }
  return Reflect.get(target, key)
}

function buildAllowlistSchemas() {
  const finiteNumber = (min: number, max: number) => z.number().finite().min(min).max(max)
  const boundedString = (max: number) => z.string().max(max)
  const hexColorString = z.string().regex(/^#[0-9a-fA-F]{3,8}$/)

  const colorOverridesSchema = z
    .record(z.string().min(1).max(40), hexColorString)
    .refine((rec) => Object.keys(rec).every((k) => TERMINAL_COLOR_KEY_SET.has(k)))

  const notificationsPortableSchema = z
    .object({
      enabled: z.boolean().optional(),
      agentTaskComplete: z.boolean().optional(),
      agentNeedsInput: z.boolean().optional(),
      terminalBell: z.boolean().optional(),
      suppressWhenFocused: z.boolean().optional(),
      customSoundId: z.enum(BUILTIN_NOTIFICATION_SOUNDS).optional(),
      customSoundVolume: finiteNumber(0, 100).optional()
    })
    .strict()

  const dictationTermSchema = z
    .object({
      term: z.string().min(1).max(120),
      heardAs: z.array(z.string().min(1).max(120)).max(20).optional(),
      hint: z.string().max(240).optional()
    })
    .strict()

  const voicePortableSchema = z
    .object({
      enabled: z.boolean().optional(),
      dictationLanguage: boundedString(32).optional(),
      dictationMode: z.enum(['toggle', 'hold']).optional(),
      dictationHoldToRecord: z.boolean().optional(),
      removeFillerWords: z.boolean().optional(),
      terminalConfirmBeforeInsert: z.boolean().optional(),
      unloadModelAfterMinutes: finiteNumber(0, 1440).nullable().optional(),
      stopAfterSilenceSeconds: finiteNumber(0, 600).nullable().optional(),
      dictationTerms: z.array(dictationTermSchema).max(200).optional(),
      dictationRepoNameHint: z.boolean().optional(),
      aiCleanup: z.boolean().optional(),
      aiCleanupInstructions: boundedString(2_000).optional(),
      dictationCorrectionWord: boundedString(64).optional()
    })
    .strict()

  const sourceControlAiPortableSchema = z
    .object({
      enabled: z.boolean().optional(),
      instructionsByOperation: z
        .record(z.string().min(1).max(64), boundedString(2_000))
        .refine((rec) => Object.keys(rec).every((k) => AI_TEXT_OPERATION_SET.has(k)))
        .optional(),
      prCreationDefaults: z
        .object({
          draft: z.boolean().optional(),
          useTemplate: z.boolean().optional(),
          generateDetailsOnOpen: z.boolean().optional(),
          openAfterCreate: z.boolean().optional()
        })
        .strict()
        .optional()
    })
    .strict()

  const commitMessageAiPortableSchema = z
    .object({
      customPrompt: boundedString(2_000).optional()
    })
    .strict()

  const globalRules = buildPortableGlobalSettingRules({
    finiteNumber,
    boundedString,
    hexColorString,
    colorOverridesSchema,
    notificationsPortableSchema,
    voicePortableSchema,
    sourceControlAiPortableSchema,
    commitMessageAiPortableSchema,
    isAllowedUiLanguage: (v) => !isPluginUiLanguage(v) && normalizeUiLanguage(v) === v,
    appIconIds: APP_ICON_IDS,
    taskProviderIds: TASK_PROVIDER_IDS,
    gitDiffEncodingIds: GIT_DIFF_ENCODING_IDS,
    tuiAgentIds: TUI_AGENT_IDS,
    maxCustomThemes: MAX_CUSTOM_THEMES
  })

  const uiRules: Record<string, SettingRule> = {
    statusBarVisible: { category: 'appearance', schema: z.boolean() },
    usagePercentageDisplay: { category: 'appearance', schema: z.enum(['used', 'remaining']) },
    statusBarUsageMode: { category: 'appearance', schema: z.enum(['verbose', 'compact']) },
    worktreeCardProperties: {
      category: 'appearance',
      schema: z.array(z.string().refine((v) => WORKTREE_CARD_PROP_IDS.has(v))).max(32)
    },
    showAgentModels: { category: 'appearance', schema: z.boolean() },
    agentActivityDisplayMode: { category: 'appearance', schema: z.enum(['compact', 'full']) },
    activityBarPosition: { category: 'appearance', schema: z.enum(['top', 'side']) },
    groupBy: {
      category: 'appearance',
      schema: z.enum(['none', 'workspace-status', 'repo', 'pr-status'])
    },
    sortBy: {
      category: 'appearance',
      schema: z.enum(['name', 'smart', 'recent', 'repo', 'manual'])
    },
    projectOrderBy: { category: 'appearance', schema: z.enum(['manual', 'recent']) },
    sidebarProjectsFirst: { category: 'appearance', schema: z.boolean() },
    hideSleepingWorkspaces: { category: 'appearance', schema: z.boolean() },
    hideDefaultBranchWorkspace: { category: 'appearance', schema: z.boolean() },
    alwaysShowDefaultBranchWorkspace: { category: 'appearance', schema: z.boolean() },
    petVisible: { category: 'appearance', schema: z.boolean() },
    petSize: { category: 'appearance', schema: finiteNumber(16, 256) },
    browserDefaultSearchEngine: {
      category: 'workflows',
      schema: z.enum(['google', 'duckduckgo', 'bing', 'kagi']).nullable()
    }
  }

  return {
    notificationsPortableSchema,
    voicePortableSchema,
    sourceControlAiPortableSchema,
    commitMessageAiPortableSchema,
    globalRules,
    uiRules
  }
}

export type AllowlistSchemas = ReturnType<typeof buildAllowlistSchemas>
let cachedAllowlistSchemas: AllowlistSchemas | null = null

export function getAllowlistSchemas(): AllowlistSchemas {
  if (!cachedAllowlistSchemas) {
    cachedAllowlistSchemas = buildAllowlistSchemas()
  }
  return cachedAllowlistSchemas
}
