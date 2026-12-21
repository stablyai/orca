import { z } from 'zod'
import { MAX_CUSTOM_CA_CERTIFICATE_LENGTH } from '../network/custom-ca-certificate'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Jira HTTP sent by the backend through main's Chromium networking (own rpc bucket per integration). */
export const DESKTOP_JIRA_HTTP_FETCH_METHOD = 'jira.http'
export const DESKTOP_HTTP_DEFAULT_MAX_BYTES = 32 * 1024 * 1024

const header = () => z.tuple([z.string().max(256), z.string().max(16_384)])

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
      maxBytes: z.number().int().positive().max(DESKTOP_HTTP_DEFAULT_MAX_BYTES),
      caCertificate: z.string().max(MAX_CUSTOM_CA_CERTIFICATE_LENGTH).optional()
    })
    .strip()
)
export type DesktopHttpFetchParams = z.infer<typeof DesktopHttpFetchParamsSchema>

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
