import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { BOT_AGENTS, BotNameSchema } from '../bot-types'
import {
  BOT_PRESET_ID_PATTERN,
  SHA256_HEX_PATTERN,
  TRUSTED_APP_EXTERNAL_KEY_PATTERN,
  TRUSTED_APP_ID_PATTERN,
  TRUSTED_APP_MAX_NAMESPACES,
  TRUSTED_APP_MAX_PRESET_IDS,
  TRUSTED_APP_NAMESPACE_PATTERN
} from '../bots/bot-trusted-app'
import { OptionalBoolean, OptionalString } from './rpc-param-primitives'

const TrustedAppIdSchema = lazyZodSchema(() =>
  z.string().regex(TRUSTED_APP_ID_PATTERN, 'Invalid trusted app id')
)

const TrustedAppNamespaceSchema = lazyZodSchema(() =>
  z.string().regex(TRUSTED_APP_NAMESPACE_PATTERN, 'Invalid trusted app namespace prefix')
)

const TrustedAppExternalKeySchema = lazyZodSchema(() =>
  z.string().regex(TRUSTED_APP_EXTERNAL_KEY_PATTERN, 'Invalid external binding key')
)

export const BotTrustedAppRegisterParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema,
    displayName: BotNameSchema,
    allowedNamespaces: z
      .array(TrustedAppNamespaceSchema)
      .min(1)
      .max(TRUSTED_APP_MAX_NAMESPACES)
      .optional(),
    allowedPresetIds: z
      .array(z.string().regex(BOT_PRESET_ID_PATTERN, 'Invalid preset id'))
      .min(1)
      .max(TRUSTED_APP_MAX_PRESET_IDS)
      .optional(),
    defaultAgent: z.enum(BOT_AGENTS).optional(),
    /** Required from local CLI; omitted only for desktop/owner UI calls. */
    approvalFingerprint: z
      .string()
      .regex(/^[0-9a-f]{12}$/, 'Invalid confirmation fingerprint')
      .optional(),
    rotateToken: OptionalBoolean,
    /** Propagated by CLI from injected agent env so agent chats cannot enroll trusted apps. */
    callerSessionId: OptionalString,
    botToken: OptionalString
  })
)

export const BotTrustedAppRevokeParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema,
    callerSessionId: OptionalString,
    botToken: OptionalString
  })
)

export const BotTrustedAppRotateTokenParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema,
    callerSessionId: OptionalString,
    botToken: OptionalString
  })
)

export const BotTrustedAppEnsureBotParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema,
    /** App-scoped capability token issued at trust enrollment; never persisted in plaintext. */
    appToken: z.string().min(16).max(512),
    externalKey: TrustedAppExternalKeySchema,
    projectId: z.string().trim().min(1).max(256).optional(),
    projectName: z.string().trim().min(1).max(200).optional(),
    name: BotNameSchema.optional(),
    agent: z.enum(BOT_AGENTS).optional(),
    /** Local directory containing manifest.json + preset files (SOUL.md, SYSTEM.md, avatar, workers). */
    presetPath: z.string().trim().min(1).max(1024).optional(),
    /** Optional canonical SHA-256 digest expected for the preset bundle. */
    expectedPresetDigest: z.string().regex(SHA256_HEX_PATTERN).optional(),
    /** Ensure the owner's Home Chat exists at rest so Web and Orca share the session immediately. Default true. */
    ensureHomeChat: OptionalBoolean
  })
)

export const BotTrustedAppInspectBindingParams = lazyZodSchema(() =>
  z
    .object({
      appId: TrustedAppIdSchema.optional(),
      externalKey: TrustedAppExternalKeySchema.optional(),
      bot: z.string().trim().min(1).max(256).optional(),
      ensureHomeChat: OptionalBoolean
    })
    .refine(
      (value) => Boolean(value.bot) || (Boolean(value.appId) && Boolean(value.externalKey)),
      'Pass either --bot or both --app and --external-key.'
    )
)

export const BotTrustedAppListBindingsParams = lazyZodSchema(() =>
  z.object({
    appId: TrustedAppIdSchema.optional()
  })
)
