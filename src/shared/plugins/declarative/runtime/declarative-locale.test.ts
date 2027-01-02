import { describe, expect, it } from 'vitest'
import { read } from './declarative-atoms'
import { createOrcaDeclarativeRuntime } from './declarative-renderer'
import { createOrcaSdk } from './declarative-sdk'
import type { OrcaBridge } from './declarative-runtime-types'

function bridgeWithHandlers(locale?: string) {
  const handlers = new Map<string, (payload: unknown) => void>()
  const bridge: OrcaBridge = {
    locale,
    on(event, handler) {
      handlers.set(event, handler)
      return {
        dispose() {
          handlers.delete(event)
        }
      }
    }
  }
  return {
    bridge,
    emit: (event: string, payload: unknown) => handlers.get(event)?.(payload)
  }
}

describe('declarative locale updates', () => {
  it('updates localeAtom from the frame locale event and ignores invalid payloads', () => {
    const { bridge, emit } = bridgeWithHandlers('en-US')
    const runtime = createOrcaDeclarativeRuntime({ post: () => {}, bridge })
    expect(read(runtime.localeAtom)).toBe('en-US')

    emit('locale', { locale: 'zh-CN' })
    expect(read(runtime.localeAtom)).toBe('zh-CN')

    emit('locale', { locale: '' })
    emit('locale', { locale: 42 })
    expect(read(runtime.localeAtom)).toBe('zh-CN')
    runtime.dispose()
  })

  it('reads the reactive locale through env.locale', () => {
    const runtime = createOrcaDeclarativeRuntime({ post: () => {}, bridge: null })
    const sdk = createOrcaSdk({
      bridge: () => null,
      theme: () => ({ colorScheme: 'dark' }),
      locale: () => read(runtime.localeAtom)
    })
    expect(sdk.env.locale).toBe('en')
    runtime.dispose()
  })
})
