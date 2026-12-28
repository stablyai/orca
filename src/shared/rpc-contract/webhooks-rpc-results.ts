import type {
  WebhookCallRow,
  WebhookCallText,
  WebhookCheckResult,
  WebhookSummary
} from './webhooks-params'

export type WebhookRpcResults = {
  'webhooks.call': WebhookCallText
  'webhooks.calls': { calls: WebhookCallRow[] }
  'webhooks.card': WebhookSummary
  'webhooks.check': WebhookCheckResult
  'webhooks.list': { hooks: WebhookSummary[] }
}
