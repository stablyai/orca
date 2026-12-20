import { describe, expect, it } from 'vitest'
import { mountWorker } from '../declarative/testing/testing-worker'
import { createMockHost } from '../declarative/testing/testing-host'
import type { PluginWorkerOrcaApi } from './plugin-worker-orca-api'

describe('commands.register', () => {
  it('lets only the current registration dispose a re-registered command', async () => {
    const handler = () => 'pong'
    let stale: { dispose(): void } | undefined
    let current: { dispose(): void } | undefined
    const mounted = await mountWorker(
      {
        default(orca: PluginWorkerOrcaApi) {
          stale = orca.commands.register('ping', handler)
          current = orca.commands.register('ping', handler)
        }
      },
      { host: createMockHost({}, []), events: [], commands: ['ping'], hooks: [] }
    )

    stale?.dispose()
    expect(await mounted.command('ping')).toBe('pong')
    current?.dispose()
    await expect(mounted.command('ping')).rejects.toThrow(
      'command: the worker registered no "ping"'
    )
  })
})

describe('memoryProviders.register', () => {
  it('exposes memoryProviders through the shipped orca/testing worker kit', async () => {
    const moduleUrl = new URL(
      '../../../../resources/plugins/declarative/orca-testing.mjs',
      import.meta.url
    ).href
    const kit: {
      mountWorker: typeof mountWorker
      mockHost: typeof createMockHost
    } = await import(/* @vite-ignore */ moduleUrl)
    let dispose: { dispose(): void } | undefined
    let duplicate: (() => void) | undefined
    const provider = { beforeTurn: async () => 'remembered' }
    const mounted = await kit.mountWorker(
      {
        default(orca: PluginWorkerOrcaApi) {
          dispose = orca.memoryProviders.register(provider)
          duplicate = () => {
            orca.memoryProviders.register({ beforeTurn: async () => null })
          }
        }
      },
      { host: kit.mockHost({}, []), events: [], commands: [], hooks: [] }
    )

    expect(dispose).toBeDefined()
    expect(duplicate).toThrow('Register one memory provider with beforeTurn per worker')
    dispose?.dispose()
    await mounted.deactivate()
  })
})
