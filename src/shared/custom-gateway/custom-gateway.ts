export const GATEWAY_KEY_ENV = 'ORCA_GATEWAY_API_KEY'

export type CustomGatewayModel = { id: string; name: string }

/** The API key never leaves the main process; `hasApiKey` is all the renderer learns. */
export type CustomGateway = {
  configPath: string
  providerId: string
  name: string
  baseURL: string
  models: CustomGatewayModel[]
  defaultModel: string
  hasApiKey: boolean
}

export type CustomGatewayUpdate = {
  providerId: string
  baseURL: string
  defaultModel: string
  /** Omitted keeps the stored key. */
  apiKey?: string
}

// These values are placed on agent command lines, so nothing a shell could interpret is allowed.
const SAFE_ID = /^[A-Za-z0-9_-]+$/
const SAFE_MODEL = /^[A-Za-z0-9._:/-]+$/
const SAFE_URL = /^https?:\/\/[A-Za-z0-9._~:/-]+$/

export function customGatewayProblem(
  gateway: Pick<CustomGateway, 'providerId' | 'baseURL' | 'defaultModel'>
): string | null {
  if (!SAFE_ID.test(gateway.providerId)) {
    return 'Provider id may only contain letters, numbers, - and _.'
  }
  if (!SAFE_URL.test(gateway.baseURL)) {
    return 'Base URL must be a plain http(s) address.'
  }
  if (!SAFE_MODEL.test(gateway.defaultModel)) {
    return 'Choose a default model.'
  }
  return null
}

/** Claude Code appends /v1/messages itself. */
export function claudeGatewayBaseUrl(baseURL: string): string {
  return baseURL.replace(/\/+$/, '').replace(/\/v1$/, '')
}

const CLAUDE_MODEL_KEYS = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL'
]

export function withClaudeGatewayEnv(
  env: Record<string, string>,
  gateway: CustomGateway,
  enabled: boolean
): Record<string, string> {
  const next = { ...env }
  for (const key of ['ANTHROPIC_BASE_URL', ...CLAUDE_MODEL_KEYS]) {
    delete next[key]
  }
  if (enabled) {
    next.ANTHROPIC_BASE_URL = claudeGatewayBaseUrl(gateway.baseURL)
    for (const key of CLAUDE_MODEL_KEYS) {
      next[key] = gateway.defaultModel
    }
  }
  return next
}

const CODEX_BLOCK = new RegExp(
  `\\s*-c model_provider=([A-Za-z0-9_-]+) -c model_providers\\.\\1\\.name=\\1 -c model_providers\\.\\1\\.base_url=\\S+ -c model_providers\\.\\1\\.env_key=${GATEWAY_KEY_ENV} -c model_providers\\.\\1\\.wire_api=responses -c model=\\S+`,
  'g'
)

export function hasCodexGatewayArgs(args: string): boolean {
  return args.search(CODEX_BLOCK) !== -1
}

/** Per-launch overrides, so no Codex config.toml is written or mirrored between accounts. */
export function withCodexGatewayArgs(
  args: string,
  gateway: CustomGateway,
  enabled: boolean
): string {
  const rest = args.replace(CODEX_BLOCK, '').trim()
  if (!enabled) {
    return rest
  }
  const id = gateway.providerId
  const block = [
    `model_provider=${id}`,
    `model_providers.${id}.name=${id}`,
    `model_providers.${id}.base_url=${gateway.baseURL}`,
    `model_providers.${id}.env_key=${GATEWAY_KEY_ENV}`,
    `model_providers.${id}.wire_api=responses`,
    `model=${gateway.defaultModel}`
  ]
    .map((value) => `-c ${value}`)
    .join(' ')
  return rest ? `${rest} ${block}` : block
}
