// Orca Cloud Bots for clients without a bots token (the CLI and mobile). They reach the C1 routes
// through Sandbox Control's gateway, `/v1/team/cloud-bots/*`, which authenticates the caller (an API
// key or a phone's device token) and forwards to the connector's `/v1/cloud-bots/*` (DESIGN 5.2).
//
// Only what the gateway forwards lives here: reads, asking and following up, stop, cancelling a merge,
// answering a question, and workspace access after a takeover. Creating, configuring and enabling a
// bot is desktop-only. Every answer is parsed with the C1 wire; permission, phase and capabilities are
// the server's, never decided here. Imports zod and the C1 wire only, so Node and Hermes both run it.
import { failureFrom, type CloudBotsGatewayFailure } from './cloud-bots-gateway-failure'
import {
  InvalidParams,
  ROUTES,
  type CloudBotsGatewayOp,
  type CloudBotsGatewayParams,
  type CloudBotsGatewayValue,
  type GatewayRoute
} from './cloud-bots-gateway-routes'
import {
  CLOUD_BOTS_FEATURES_HEADER,
  CLOUD_BOTS_ORG_HEADER
} from '../cloud-bots/cloud-bots-wire-primitives'

export { CLOUD_BOTS_GATEWAY_BASE } from './cloud-bots-gateway-routes'
export type { CloudBotsGatewayOp, CloudBotsGatewayParams, CloudBotsGatewayValue }

const DEFAULT_TIMEOUT_MS = 20_000

export type { CloudBotsGatewayFailure }

export type CloudBotsGatewayResult<T> =
  | { ok: true; value: T; features: string[] }
  | { ok: false; error: CloudBotsGatewayFailure }

export type CloudBotsGatewayClient = {
  call<K extends CloudBotsGatewayOp>(
    op: K,
    params: CloudBotsGatewayParams<K>,
    options?: { signal?: AbortSignal; requestId?: string }
  ): Promise<CloudBotsGatewayResult<CloudBotsGatewayValue<K>>>
}

export function createCloudBotsGatewayClient(deps: {
  /** The control plane origin (Sandbox Control), e.g. https://api.orca.dev. No trailing slash needed. */
  baseUrl: string
  /** A bearer for each request: an API key, or a freshly signed device token. */
  token: () => string | Promise<string>
  /** The team the client acts for; the gateway refuses a token from another team. */
  orgId?: string | null
  /** A fresh idempotency key for each mutation (8-64 of [A-Za-z0-9_-]). */
  newRequestId: () => string
  fetch?: typeof globalThis.fetch
}): CloudBotsGatewayClient {
  const fetchImpl = deps.fetch ?? globalThis.fetch
  const origin = deps.baseUrl.replace(/\/+$/, '')
  return {
    async call(op, params, options = {}) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ROUTES is keyed by op; each entry's params and response match its own key
      const definition = ROUTES[op] as unknown as GatewayRoute<
        typeof params,
        CloudBotsGatewayValue<typeof op>
      >
      let path: string
      let body: unknown
      const requestId = options.requestId ?? deps.newRequestId()
      try {
        path = definition.path(params)
        body = definition.body ? definition.body(params, requestId) : undefined
      } catch (error) {
        if (error instanceof InvalidParams) {
          return { ok: false, error: { code: 'invalid_params', status: null } }
        }
        throw error
      }
      // Hermes lacks AbortSignal.timeout/any, so the deadline is a plain controller.
      const controller = new AbortController()
      const timer = setTimeout(
        () => controller.abort(),
        definition.timeoutMs?.(params) ?? DEFAULT_TIMEOUT_MS
      )
      const onAbort = () => controller.abort()
      options.signal?.addEventListener('abort', onAbort)
      let response: Response
      try {
        response = await fetchImpl(`${origin}${path}`, {
          method: definition.method,
          headers: {
            authorization: `Bearer ${await deps.token()}`,
            accept: 'application/json',
            ...(deps.orgId ? { [CLOUD_BOTS_ORG_HEADER]: deps.orgId } : {}),
            ...(body === undefined ? {} : { 'content-type': 'application/json' })
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          // Why: a redirect could carry the bearer to another origin.
          redirect: 'error',
          signal: controller.signal
        })
      } catch {
        return {
          ok: false,
          error: {
            code: options.signal?.aborted
              ? 'aborted'
              : controller.signal.aborted
                ? 'timeout'
                : 'unreachable',
            status: null,
            // A mutation may have landed: retrying with the same requestId replays its answer.
            ...(definition.method === 'POST' ? { retryable: true } : {})
          }
        }
      } finally {
        clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
      }
      const raw: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        return { ok: false, error: failureFrom(response.status, raw) }
      }
      const parsed = definition.response.safeParse(raw)
      if (!parsed.success) {
        return { ok: false, error: { code: 'invalid_response', status: response.status } }
      }
      const features = (response.headers.get(CLOUD_BOTS_FEATURES_HEADER) ?? '')
        .split(',')
        .map((feature) => feature.trim())
        .filter(Boolean)
      return { ok: true, value: parsed.data, features }
    }
  }
}
