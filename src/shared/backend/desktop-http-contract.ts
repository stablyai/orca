import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Jira HTTP sent by the backend through main's Chromium networking (own rpc bucket per integration). */
export const DESKTOP_JIRA_HTTP_FETCH_METHOD = 'jira.http'
/** Usage data HTTP sent by the backend through main's Chromium networking (own rpc bucket). */
export const DESKTOP_TELEMETRY_HTTP_FETCH_METHOD = 'telemetry.http'
/** Provider rate-limit HTTP sent by the backend through main's Chromium networking (own rpc bucket). */
export const DESKTOP_RATE_LIMIT_HTTP_FETCH_METHOD = 'rateLimits.http'
export const DESKTOP_TELEMETRY_HOST = 'https://us.i.posthog.com'
export const DESKTOP_TELEMETRY_BATCH_URL = `${DESKTOP_TELEMETRY_HOST}/batch/`
export const DESKTOP_HTTP_DEFAULT_MAX_BYTES = 32 * 1024 * 1024
export const DESKTOP_RATE_LIMIT_HTTP_MAX_BYTES = 2 * 1024 * 1024

const header = () => z.tuple([z.string().max(256), z.string().max(16_384)])
const optionalProxySettings = () =>
  z
    .object({
      httpProxyUrl: z.string().max(4096).optional(),
      httpProxyBypassRules: z.string().max(4096).optional()
    })
    .strip()
    .optional()

export const DesktopHttpFetchParamsSchema = lazyZodSchema(() =>
  z
    .object({
      url: z
        .string()
        .max(16_384)
        .refine((url) => /^https?:\/\//i.test(url), 'Only http and https URLs are allowed'),
      method: z.string().min(1).max(16),
      headers: z.array(header()).max(256),
      body: z.string().nullable(),
      redirect: z.enum(['follow', 'error', 'manual']),
      maxBytes: z.number().int().positive().max(DESKTOP_HTTP_DEFAULT_MAX_BYTES)
    })
    .strip()
)
export type DesktopHttpFetchParams = z.infer<typeof DesktopHttpFetchParamsSchema>

export const DesktopTelemetryHttpFetchParamsSchema = lazyZodSchema(() =>
  z
    .object({
      url: z.literal(DESKTOP_TELEMETRY_BATCH_URL),
      method: z.literal('POST'),
      headers: z.array(header()).max(256),
      body: z.string().nullable(),
      redirect: z.literal('error'),
      maxBytes: z.number().int().positive().max(DESKTOP_HTTP_DEFAULT_MAX_BYTES)
    })
    .strip()
)

export const DesktopRateLimitHttpParamsSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('plain'),
        url: z
          .string()
          .max(16_384)
          .refine((url) => /^https?:\/\//i.test(url), 'Only http and https URLs are allowed'),
        method: z.enum(['GET', 'POST']),
        headers: z.array(header()).max(64),
        body: z.string().max(65_536).nullable(),
        redirect: z.enum(['follow', 'error', 'manual']),
        maxBytes: z.number().int().positive().max(DESKTOP_RATE_LIMIT_HTTP_MAX_BYTES),
        proxy: optionalProxySettings()
      })
      .strip(),
    z
      .object({
        kind: z.literal('minimax-cookie'),
        mode: z.enum(['session-cookie-jar', 'manual-cookie-header']),
        endpoint: z.string().max(2048),
        cookie: z.string().min(1).max(32_768),
        groupId: z.string().max(256).nullable(),
        maxBytes: z.number().int().positive().max(DESKTOP_RATE_LIMIT_HTTP_MAX_BYTES)
      })
      .strip(),
    z
      .object({
        kind: z.literal('minimax-clear')
      })
      .strip(),
    z
      .object({
        kind: z.literal('opencode-cookie'),
        url: z.string().max(2048),
        headers: z.array(header()).max(64),
        redirect: z.enum(['follow', 'error', 'manual']),
        maxBytes: z.number().int().positive().max(DESKTOP_RATE_LIMIT_HTTP_MAX_BYTES),
        authCookies: z
          .array(
            z
              .object({
                name: z.enum(['auth', '__Host-auth', '__Host-console_session']),
                value: z.string().min(1).max(16_384)
              })
              .strip()
          )
          .min(1)
          .max(3),
        proxy: optionalProxySettings()
      })
      .strip(),
    z
      .object({
        kind: z.literal('cursor-cookie'),
        url: z.string().max(2048),
        method: z.enum(['GET', 'POST']),
        subject: z.string().min(1).max(512),
        rawToken: z.string().min(1).max(16_384),
        proxy: optionalProxySettings()
      })
      .strip()
  ])
)
export type DesktopRateLimitHttpParams = z.infer<typeof DesktopRateLimitHttpParamsSchema>

// JSON crosses as text (always UTF-8); every other body is base64 so no bytes are lost.
export const DesktopHttpFetchResultSchema = lazyZodSchema(() =>
  z
    .object({
      status: z.number().int(),
      statusText: z.string(),
      url: z.string(),
      redirected: z.boolean(),
      // Main is trusted and already capped the body; a header count cap would only fail real responses.
      headers: z.array(header()),
      body: z.string(),
      bodyEncoding: z.enum(['text', 'base64'])
    })
    .strip()
)
export type DesktopHttpFetchResult = z.infer<typeof DesktopHttpFetchResultSchema>

export function isTextualContentType(contentType: string | null): boolean {
  return /^\s*application\/([\w.-]+\+)?json\b/i.test(contentType ?? '')
}
