import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const MAX_SHARE_EMAIL_LENGTH = 254

/** An email as a share stores and compares it, as the contract's normalizeShareEmail does. */
export function normalizeShareEmail(email: string): string {
  return email.trim().toLowerCase()
}

export const BotShareEmailSchema = lazyZodSchema(() =>
  z
    .email()
    .max(MAX_SHARE_EMAIL_LENGTH)
    .refine((email) => email === normalizeShareEmail(email))
)
