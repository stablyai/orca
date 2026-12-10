import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Jira HTTP sent by the backend through main's Chromium networking (own rpc bucket per integration). */
export const DESKTOP_JIRA_HTTP_FETCH_METHOD = 'jira.http'
export const DESKTOP_HTTP_DEFAULT_MAX_BYTES = 32 * 1024 * 1024

const HeaderListSchema = z.array(z.tuple([z.string().max(256), z.string().max(16_384)])).max(256)

export const DesktopHttpFetchParamsSchema = lazyZodSchema(() =>
  z
    .object({
      url: z
        .string()
        .max(16_384)
        .refine((url) => /^https?:\/\//i.test(url), 'Only http and https URLs are allowed'),
      method: z.string().min(1).max(16),
      headers: HeaderListSchema,
      body: z.string().nullable(),
      redirect: z.enum(['follow', 'error', 'manual']),
      maxBytes: z.number().int().positive().max(DESKTOP_HTTP_DEFAULT_MAX_BYTES)
    })
    .strip()
)
export type DesktopHttpFetchParams = z.infer<typeof DesktopHttpFetchParamsSchema>

// JSON and text cross as text; only binary bodies pay the base64 cost.
export const DesktopHttpFetchResultSchema = lazyZodSchema(() =>
  z
    .object({
      status: z.number().int(),
      statusText: z.string(),
      url: z.string(),
      redirected: z.boolean(),
      headers: HeaderListSchema,
      body: z.string(),
      bodyEncoding: z.enum(['text', 'base64'])
    })
    .strip()
)
export type DesktopHttpFetchResult = z.infer<typeof DesktopHttpFetchResultSchema>

export function isTextualContentType(contentType: string | null): boolean {
  return /^\s*(text\/|application\/([\w.-]+\+)?(json|xml)\b)/i.test(contentType ?? '')
}
