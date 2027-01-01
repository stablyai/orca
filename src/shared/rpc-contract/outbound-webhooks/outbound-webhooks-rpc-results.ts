import type {
  OutboundWebhookTestResult,
  OutboundWebhookView
} from '../../outbound-webhooks/outbound-webhook-types'

export type OutboundWebhookRpcResults = {
  'outboundWebhooks.register': {
    webhook: OutboundWebhookView
    /** Returned once only when Orca generated the secret on registration; omitted when caller supplied it or on idempotent replay. */
    generatedSecret?: string
  }
  'outboundWebhooks.list': {
    webhooks: OutboundWebhookView[]
  }
  'outboundWebhooks.update': {
    webhook: OutboundWebhookView
    /** Returned once only when rotateSecret generated a new secret. */
    generatedSecret?: string
  }
  'outboundWebhooks.delete': {
    deleted: boolean
  }
  'outboundWebhooks.test': OutboundWebhookTestResult
}
