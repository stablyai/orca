import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const GatewayClientCsrParams = lazyZodSchema(() => z.object({}).strict())

const Pem = (label: string) =>
  z
    .string()
    .max(16_384)
    .refine((text) => text.includes(`-----BEGIN ${label}-----`), `Expected a PEM ${label}`)

export const GatewayClientCertPutParams = lazyZodSchema(() =>
  z
    .object({
      certPem: Pem('CERTIFICATE'),
      caPem: Pem('CERTIFICATE'),
      gatewayUrl: z.string().url().max(2048)
    })
    .strict()
)

/** `relayClient.certPut`, as a coordinator on a build before the rename to credential gateway sends it. */
export const LegacyGatewayClientCertPutParams = lazyZodSchema(() =>
  z
    .object({
      certPem: Pem('CERTIFICATE'),
      caPem: Pem('CERTIFICATE'),
      relayUrl: z.string().url().max(2048)
    })
    .strict()
)
