import { isPlainRecord } from '../validation/plain-record'

export const DSH_GATEWAY_KEY_ENV = 'ORCA_DSH_GATEWAY_API_KEY'

export type DshGatewayStatus =
  | 'connected'
  | 'unauthorized'
  | 'model-missing'
  | 'unverified'
  | 'unreachable'

export type DshLocalGateway = {
  enabled: boolean
  baseUrl: string
  model: string
  api: 'openai-completions' | 'openai-responses'
}

export function normalizeDshGatewayBaseUrl(input: string): string | undefined {
  const value = input.trim()
  if (!/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(value)) {
    return undefined
  }
  if (/[\s\\?#{}]/.test(value) || /\p{Cc}/u.test(value) || !URL.canParse(value)) {
    return undefined
  }
  const url = new URL(value)
  return url.origin + url.pathname.replace(/\/+$/, '')
}

export function normalizeDshLocalGateway(input: unknown): DshLocalGateway | undefined {
  if (!isPlainRecord(input)) {
    return undefined
  }
  const { enabled, baseUrl, model, api } = input
  if (typeof enabled !== 'boolean' || typeof baseUrl !== 'string' || typeof model !== 'string') {
    return undefined
  }
  const endpoint = normalizeDshGatewayBaseUrl(baseUrl)
  const id = model.trim()
  if (!endpoint || !id || /[\s{}]/.test(id) || /\p{Cc}/u.test(id)) {
    return undefined
  }
  if (api !== 'openai-completions' && api !== 'openai-responses') {
    return undefined
  }
  return { enabled, baseUrl: endpoint, model: id, api }
}

export function requireDshLocalGateway(input: unknown): DshLocalGateway {
  const gateway = normalizeDshLocalGateway(input)
  if (!gateway) {
    throw new Error('Invalid DeepSeek Harness local gateway settings')
  }
  return gateway
}
