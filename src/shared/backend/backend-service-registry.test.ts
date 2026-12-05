import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { BackendBootstrapSchema } from './backend-service-contract'
import {
  BACKEND_CAPABILITIES,
  BACKEND_RPC_CHANNEL_LIMITS,
  BACKEND_SERVICE_NAMES,
  BACKEND_SERVICE_REGISTRY,
  backendServiceReadyTimeoutMs,
  backendServiceReadyType,
  createBackendServiceClient,
  findBackendServiceByChannel,
  getBackendServiceDescriptor
} from './backend-service-registry'
import {
  CATALOG_SERVICE_NAME,
  CATALOG_WORKER_ENTRY,
  CATALOG_WORKER_ROLE,
  catalogServiceContract
} from './services/catalog-contract'
import { usageServiceContract } from './services/usage-contract'

describe('backend-service-registry', () => {
  it('derives bootstrap services, capabilities, channel limits, and readiness timeouts from the single table', () => {
    expect(BACKEND_SERVICE_NAMES).toEqual(['usage', 'catalog'])
    expect(BACKEND_CAPABILITIES).toEqual([
      'usage',
      'usage.catalog',
      'usage.claudeProfileDirs',
      'usage.openCodeAccountDataDirs',
      'usage.telemetry',
      'catalog'
    ])
    expect(BACKEND_RPC_CHANNEL_LIMITS.channels).toEqual({ usage: 32, catalog: 8 })
    expect(getBackendServiceDescriptor('catalog')).toMatchObject({
      placement: 'worker',
      entry: CATALOG_WORKER_ENTRY,
      keepAlive: 'demand',
      fallback: 'main-when-degraded',
      workerHeapLimitMb: 512
    })
    expect(CATALOG_SERVICE_NAME).toBe('catalog')
    expect(CATALOG_WORKER_ROLE).toBe('orca-worktree-catalog')
    expect(catalogServiceContract.service).toBe('catalog')
    expect(findBackendServiceByChannel('catalog')?.name).toBe('catalog')
    expect(findBackendServiceByChannel('unknown')).toBeUndefined()
    expect(backendServiceReadyTimeoutMs('catalog', 'linux')).toBe(10_000)
    expect(backendServiceReadyTimeoutMs('catalog', 'win32')).toBe(20_000)
    expect(backendServiceReadyType('catalog')).toBe('serviceReady:catalog')

    const baseBootstrap = {
      protocol: 1 as const,
      requiredCapabilities: [...BACKEND_CAPABILITIES],
      build: '1.0.0',
      paths: { userData: '/tmp/orca' },
      appPath: '/tmp/app',
      isPackaged: false
    }
    expect(
      BackendBootstrapSchema.safeParse({ ...baseBootstrap, services: ['usage'] }).success
    ).toBe(true)
    expect(
      BackendBootstrapSchema.safeParse({ ...baseBootstrap, services: [...BACKEND_SERVICE_NAMES] })
        .success
    ).toBe(true)
    expect(
      BackendBootstrapSchema.safeParse({ ...baseBootstrap, services: ['unknown'] }).success
    ).toBe(false)
    expect(Object.keys(BACKEND_SERVICE_REGISTRY)).toEqual(['usage', 'catalog'])
  })

  it('builds a typed contract client that validates params, results, and event payloads', async () => {
    const call = vi.fn(async (): Promise<unknown> => ({ ok: true }))
    let emitEvent: ((data: unknown, seq: number) => void) | undefined
    const unsubscribe = vi.fn()
    const subscribe = vi.fn(
      async (_service: string, _event: string, listener: (data: unknown, seq: number) => void) => {
        emitEvent = listener
        return unsubscribe
      }
    )

    const usageClient = createBackendServiceClient(usageServiceContract, { call, subscribe })
    await expect(
      usageClient.call('public', { method: 'claudeUsage:getSummary', params: {} })
    ).resolves.toEqual({ ok: true })
    expect(call).toHaveBeenCalledWith(
      'usage',
      'usage.public',
      { method: 'claudeUsage:getSummary', params: {} },
      undefined
    )
    await expect(usageClient.call('public', { method: '' })).rejects.toThrow()
    expect(call).toHaveBeenCalledTimes(1)

    const eventContract = {
      service: 'usage' as const,
      methods: {
        ping: { params: z.object({ id: z.number() }), result: z.object({ pong: z.number() }) }
      },
      events: {
        state: z.object({ count: z.number() })
      }
    }
    call.mockResolvedValueOnce({ pong: 7 })
    const client = createBackendServiceClient(eventContract, { call, subscribe })
    await expect(client.call('ping', { id: 7 })).resolves.toEqual({ pong: 7 })

    const received: { count: number; seq: number }[] = []
    const off = await client.on('state', (data, seq) => received.push({ count: data.count, seq }))
    emitEvent?.({ count: 3 }, 1)
    expect(received).toEqual([{ count: 3, seq: 1 }])
    off()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})
