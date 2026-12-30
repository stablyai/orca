import type {
  WebhookCallRow,
  WebhookCallText,
  WebhookCheckResult,
  WebhookKey,
  WebhookSummary
} from './webhooks-params'

export type WebhookRpcResults = {
  'webhooks.call': WebhookCallText
  'webhooks.calls': { calls: WebhookCallRow[] }
  'webhooks.card': WebhookSummary
  'webhooks.check': WebhookCheckResult
  'webhooks.delete': { removed: boolean; pending: boolean }
  'webhooks.list': { hooks: WebhookSummary[] }
  'webhooks.pause': { paused: boolean; pending: boolean }
  'webhooks.reveal': WebhookKey
  'webhooks.rotate': { cancelledCalls: number }
  'webhooks.sample': { callId: string }
  'webhooks.secret': { secret?: string }
}
