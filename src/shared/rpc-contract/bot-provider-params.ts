import * as z from 'zod'
import {
  BOT_PROVIDER_ADAPTERS,
  BOT_PROVIDER_PROTOCOLS,
  validateProviderBaseUrl
} from '../bots/bot-provider-types'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { OptionalString, requiredString } from './rpc-param-primitives'

const OptionalBaseUrl = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .max(2048)
    .refine((value) => value === '' || validateProviderBaseUrl(value).ok, {
      message: 'Remote provider Base URL must use HTTPS (HTTP is allowed only for localhost).'
    })
    .optional()
)

export const BotProvidersList = lazyZodSchema(() =>
  z.object({
    executionHostId: OptionalString
  })
)
export type BotProvidersListParams = z.infer<typeof BotProvidersList>

export const BotProviderCreate = lazyZodSchema(() =>
  z.object({
    displayName: requiredString('Missing provider name').pipe(z.string().max(120)),
    adapter: z.enum(BOT_PROVIDER_ADAPTERS),
    protocol: z.enum(BOT_PROVIDER_PROTOCOLS),
    baseUrl: OptionalBaseUrl,
    defaultModel: OptionalString,
    /** Optional initial API key; stored only in OS keychain and never echoed back. */
    apiKey: OptionalString,
    executionHostId: OptionalString
  })
)
export type BotProviderCreateParams = z.infer<typeof BotProviderCreate>

export const BotProviderUpdate = lazyZodSchema(() =>
  z.object({
    providerId: requiredString('Missing provider id'),
    displayName: z.string().trim().min(1).max(120).optional(),
    baseUrl: z
      .string()
      .trim()
      .max(2048)
      .refine((value) => value === '' || validateProviderBaseUrl(value).ok, {
        message: 'Remote provider Base URL must use HTTPS (HTTP is allowed only for localhost).'
      })
      .nullable()
      .optional(),
    defaultModel: z.string().trim().max(256).nullable().optional(),
    executionHostId: OptionalString
  })
)
export type BotProviderUpdateParams = z.infer<typeof BotProviderUpdate>

export const BotProviderDelete = lazyZodSchema(() =>
  z.object({
    providerId: requiredString('Missing provider id'),
    executionHostId: OptionalString
  })
)
export type BotProviderDeleteParams = z.infer<typeof BotProviderDelete>

export const BotProviderSetCredential = lazyZodSchema(() =>
  z.object({
    providerId: requiredString('Missing provider id'),
    apiKey: requiredString('Missing API key').pipe(z.string().max(4096)),
    executionHostId: OptionalString
  })
)
export type BotProviderSetCredentialParams = z.infer<typeof BotProviderSetCredential>

export const BotProviderDeleteCredential = lazyZodSchema(() =>
  z.object({
    providerId: requiredString('Missing provider id'),
    executionHostId: OptionalString
  })
)
export type BotProviderDeleteCredentialParams = z.infer<typeof BotProviderDeleteCredential>

export const BotProviderTestConnection = lazyZodSchema(() =>
  z.object({
    providerId: requiredString('Missing provider id'),
    modelOverride: OptionalString,
    executionHostId: OptionalString
  })
)
export type BotProviderTestConnectionParams = z.infer<typeof BotProviderTestConnection>
