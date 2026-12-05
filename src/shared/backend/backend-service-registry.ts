import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import type { BackendChannelLimits } from './backend-port-rpc-limits'

export type BackendServiceKeepAlive = 'demand' | 'while-enabled'

export type BackendServiceDescriptor = {
  readonly name: BackendServiceName
  readonly channel: string
  readonly placement: 'loop' | 'worker'
  readonly entry?: string
  readonly keepAlive: BackendServiceKeepAlive
  readonly fallback: 'main' | 'main-when-degraded' | 'none'
  readonly timeouts: {
    readonly readyMs: number
    readonly windowsReadyMs: number
    readonly callMs: number
    readonly workerStopMs?: number
  }
  readonly limit: number
  readonly capabilities: readonly string[]
  readonly workerHeapLimitMb?: number
  readonly relayBudgetBytes?: number
}

/** Single source of truth for every service hosted in the backend utility process. */
export const BACKEND_SERVICE_REGISTRY = {
  usage: {
    name: 'usage',
    channel: 'usage',
    placement: 'loop',
    keepAlive: 'demand',
    fallback: 'none',
    timeouts: { readyMs: 10_000, windowsReadyMs: 20_000, callMs: 30_000 },
    limit: 32,
    capabilities: [
      'usage',
      'usage.catalog',
      'usage.claudeProfileDirs',
      'usage.openCodeAccountDataDirs',
      'usage.telemetry'
    ]
  },
  catalog: {
    name: 'catalog',
    channel: 'catalog',
    placement: 'worker',
    entry: 'worktree-catalog-worker-entry.js',
    keepAlive: 'demand',
    fallback: 'main-when-degraded',
    timeouts: { readyMs: 10_000, windowsReadyMs: 20_000, callMs: 15_000, workerStopMs: 2_000 },
    limit: 8,
    capabilities: ['catalog'],
    workerHeapLimitMb: 512,
    relayBudgetBytes: 32 * 2 ** 20
  }
} as const satisfies Record<string, Omit<BackendServiceDescriptor, 'name'> & { name: string }>

export type BackendServiceName = keyof typeof BACKEND_SERVICE_REGISTRY
export const BACKEND_SERVICE_NAMES = [
  'usage',
  'catalog'
] as const satisfies readonly BackendServiceName[]
export const BackendServiceNameSchema = lazyZodSchema(() => z.enum(BACKEND_SERVICE_NAMES))
export const BACKEND_CAPABILITIES: readonly string[] = BACKEND_SERVICE_NAMES.flatMap(
  (name) => BACKEND_SERVICE_REGISTRY[name].capabilities
)
export const BACKEND_RPC_CHANNEL_LIMITS: BackendChannelLimits = {
  defaultLimit: 32,
  channels: Object.fromEntries(
    BACKEND_SERVICE_NAMES.map((name) => [
      BACKEND_SERVICE_REGISTRY[name].channel,
      BACKEND_SERVICE_REGISTRY[name].limit
    ])
  )
}

export const getBackendServiceDescriptor = (name: BackendServiceName): BackendServiceDescriptor =>
  BACKEND_SERVICE_REGISTRY[name]

export const findBackendServiceByChannel = (
  channel: string
): BackendServiceDescriptor | undefined =>
  BACKEND_SERVICE_NAMES.map((n) => BACKEND_SERVICE_REGISTRY[n]).find((d) => d.channel === channel)

export const backendServiceReadyTimeoutMs = (
  name: BackendServiceName,
  platform: string = typeof process !== 'undefined' ? process.platform : 'linux'
): number =>
  platform === 'win32'
    ? BACKEND_SERVICE_REGISTRY[name].timeouts.windowsReadyMs
    : BACKEND_SERVICE_REGISTRY[name].timeouts.readyMs

export const backendServiceReadyType = (
  name: BackendServiceName
): `serviceReady:${BackendServiceName}` => `serviceReady:${name}`

export type BackendServiceContract<
  Name extends BackendServiceName = BackendServiceName,
  Methods extends Record<string, { readonly params: z.ZodType; readonly result: z.ZodType }> =
    Record<string, { readonly params: z.ZodType; readonly result: z.ZodType }>,
  Events extends Record<string, z.ZodType> = Record<string, z.ZodType>
> = {
  readonly service: Name
  readonly methods: Methods
  readonly events?: Events
}

export type BackendServiceClient<Contract extends BackendServiceContract> = {
  call<K extends keyof Contract['methods'] & string>(
    method: K,
    params: z.input<Contract['methods'][K]['params']>,
    signal?: AbortSignal
  ): Promise<z.output<Contract['methods'][K]['result']>>
  on<K extends keyof NonNullable<Contract['events']> & string>(
    event: K,
    listener: (data: z.output<NonNullable<Contract['events']>[K]>, seq: number) => void,
    params?: unknown
  ): Promise<() => void>
}

/** Builds a typed proxy client over a registered backend service contract. */
export function createBackendServiceClient<Contract extends BackendServiceContract>(
  contract: Contract,
  transport: {
    call(
      service: BackendServiceName,
      method: string,
      params?: unknown,
      signal?: AbortSignal
    ): Promise<unknown>
    subscribe(
      service: BackendServiceName,
      event: string,
      listener: (data: unknown, seq: number) => void,
      params?: unknown
    ): Promise<() => void>
  }
): BackendServiceClient<Contract> {
  const { channel } = getBackendServiceDescriptor(contract.service)
  return {
    async call<K extends keyof Contract['methods'] & string>(
      method: K,
      params: z.input<Contract['methods'][K]['params']>,
      signal?: AbortSignal
    ): Promise<z.output<Contract['methods'][K]['result']>> {
      const spec = contract.methods[method]
      const raw = await transport.call(
        contract.service,
        `${channel}.${method}`,
        spec.params.parse(params),
        signal
      )
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spec.result.parse validates and produces z.output<Contract['methods'][K]['result']>.
      return spec.result.parse(raw) as z.output<Contract['methods'][K]['result']>
    },
    on<K extends keyof NonNullable<Contract['events']> & string>(
      event: K,
      listener: (data: z.output<NonNullable<Contract['events']>[K]>, seq: number) => void,
      params?: unknown
    ): Promise<() => void> {
      const schema = contract.events?.[event]
      return transport.subscribe(
        contract.service,
        event,
        (data, seq) => {
          const parsed = schema ? schema.parse(data) : data
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: schema.parse validates and produces z.output<NonNullable<Contract['events']>[K]>.
          listener(parsed as z.output<NonNullable<Contract['events']>[K]>, seq)
        },
        params
      )
    }
  }
}
