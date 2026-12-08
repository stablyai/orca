// The host-owned local webhook settings (host-owned-settings.ts spreads them in): schema and fallbacks.
import * as z from 'zod'
import { isLocalWebhookBindAddress } from './local-webhook-bind-address'

export const localWebhookHostSettings = {
  // A function, so the schemas are built only with host-owned-settings.ts's own schema.
  shape: () => ({
    // The host runs the local webhook listener (shared/webhooks/local-webhook-settings.ts).
    localWebhooksEnabled: z.boolean(),
    // An IP literal, or empty for the default: a name the listener can't bind would leave no route.
    localWebhooksBindAddress: z
      .string()
      .max(256)
      .refine((value) => value.trim() === '' || isLocalWebhookBindAddress(value)),
    localWebhooksPort: z.number().int().min(1).max(65535),
    localWebhooksPublicUrl: z.string().max(2048)
  }),
  fallbacks: {
    localWebhooksEnabled: false,
    localWebhooksBindAddress: '127.0.0.1',
    localWebhooksPort: 6790,
    localWebhooksPublicUrl: ''
  }
}
