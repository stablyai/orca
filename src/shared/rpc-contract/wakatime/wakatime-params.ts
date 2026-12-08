import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  getDefaultWakaTimeSettings,
  normalizeWakaTimeSettings,
  WAKATIME_CATEGORIES,
  type WakaTimeActivityEvent,
  type WakaTimeOpenProject,
  type WakaTimeSettings,
  type WakaTimeStatusSnapshot
} from '../../wakatime/wakatime-types'

export { getDefaultWakaTimeSettings }

export const WakaTimeSettingsSchema: z.ZodType<WakaTimeSettings, unknown> = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean(),
      apiUrl: z.string(),
      statusBarEnabled: z.boolean(),
      statusBarShowToday: z.boolean(),
      statusBarShowActivity: z.boolean(),
      trackEditor: z.boolean(),
      trackTerminal: z.boolean(),
      trackAgents: z.boolean(),
      trackBrowser: z.boolean(),
      browserTrackMode: z.enum(['domain', 'url']),
      trackGitReview: z.boolean(),
      syncAiHeartbeats: z.boolean(),
      relayModeEnabled: z.boolean(),
      relayTargetMode: z.enum(['open', 'selected']).default('open'),
      relayProjects: z.array(z.string()).default([]),
      relayPrimaryProjects: z.array(z.string()).default([]),
      relayIntervalSeconds: z.number().int().min(30).max(1800).optional(),
      relayIntervalMaxSeconds: z.number().int().min(30).max(1800).optional(),
      relayIntervalMinutes: z.number().int().min(1).max(30).optional(),
      relayIntervalMaxMinutes: z.number().int().min(1).max(30).optional(),
      heartbeatIntervalSeconds: z.number().int().min(30).max(600),
      flushIntervalSeconds: z.number().int().min(10).max(120),
      debugLogging: z.boolean(),
      excludePatterns: z.array(z.string())
    })
    .transform((data) => normalizeWakaTimeSettings(data, getDefaultWakaTimeSettings()))
)

export const WakaTimeActivityEventParam: z.ZodType<WakaTimeActivityEvent> = lazyZodSchema(() =>
  z
    .object({
      entity: z.string().min(1),
      entityType: z.enum(['file', 'app', 'domain', 'url']),
      category: z.enum(WAKATIME_CATEGORIES),
      source: z.enum([
        'editor',
        'editor-save',
        'editor-read',
        'terminal',
        'agent',
        'git-review',
        'browser',
        'workspace',
        'relay'
      ]),
      isWrite: z.boolean().optional(),
      isUnsavedEntity: z.boolean().optional(),
      project: z.string().optional(),
      projectFolder: z.string().optional(),
      explicitProject: z.boolean().optional(),
      branch: z.string().optional(),
      language: z.string().optional(),
      lineNumber: z.number().optional(),
      cursorPos: z.number().optional(),
      linesInFile: z.number().optional(),
      isRemote: z.boolean().optional(),
      isAiActivity: z.boolean().optional(),
      time: z.number().optional()
    })
    .strict()
)

export const WakaTimeOpenProjectParam: z.ZodType<WakaTimeOpenProject> = lazyZodSchema(() =>
  z
    .object({
      project: z.string(),
      projectFolder: z.string(),
      branch: z.string().optional(),
      isRemote: z.boolean(),
      hostId: z.string().optional()
    })
    .strict()
)

export const WakaTimeSyncOpenProjectsParams = lazyZodSchema(() =>
  z
    .object({
      projects: z.array(WakaTimeOpenProjectParam)
    })
    .strict()
)

export const WakaTimeSetApiKeyParams = lazyZodSchema(() =>
  z
    .object({
      apiKey: z.string().trim().min(1)
    })
    .strict()
)

export const WakaTimeSetOAuthTokenParams = lazyZodSchema(() =>
  z
    .object({
      token: z.string().trim().min(1)
    })
    .strict()
)

export const WakaTimeUnsubscribeStatusParams = lazyZodSchema(() =>
  z
    .object({
      subscriptionId: z.string().min(1)
    })
    .strict()
)

export type WakaTimeStatusStreamEvent =
  | { type: 'ready'; subscriptionId: string; snapshot: WakaTimeStatusSnapshot | null }
  | { type: 'status'; snapshot: WakaTimeStatusSnapshot }
  | { type: 'end' }
