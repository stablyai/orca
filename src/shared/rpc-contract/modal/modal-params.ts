import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

// Why bounded and unspaced: both values become environment variables of the `modal` child process.
const tokenPart = (label: string): z.ZodString =>
  z
    .string()
    .min(1, `Enter a Modal ${label}.`)
    .max(512)
    .regex(/^[\x21-\x7e]+$/, `A Modal ${label} has no spaces or line breaks.`)

export const ModalConnectParams = lazyZodSchema(() =>
  z.object({
    tokenId: tokenPart('token id'),
    tokenSecret: tokenPart('token secret')
  })
)

/** A Modal environment name; it is passed as an argument, so it must not read as an option. */
export const MODAL_ENVIRONMENT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export const ModalContainersListParams = lazyZodSchema(() =>
  z
    .object({
      environment: z
        .string()
        .regex(MODAL_ENVIRONMENT_NAME_PATTERN, 'Invalid Modal environment name')
        .optional()
    })
    .optional()
)
