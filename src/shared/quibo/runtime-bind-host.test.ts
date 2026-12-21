import { describe, expect, it } from 'vitest'
import { resolveQuiboRuntimeBindHost } from './runtime-bind-host'

describe('resolveQuiboRuntimeBindHost', () => {
  it('returns undefined when unset or blank', () => {
    expect(resolveQuiboRuntimeBindHost({})).toBeUndefined()
    expect(resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: '   ' })).toBeUndefined()
  })

  it('returns a trimmed tailnet or loopback IP', () => {
    expect(resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: ' 100.110.82.11 ' })).toBe(
      '100.110.82.11'
    )
    expect(resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: '127.0.0.1' })).toBe('127.0.0.1')
  })

  it('rejects wildcard all-interface binds and whitespace', () => {
    expect(resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: '0.0.0.0' })).toBeUndefined()
    expect(resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: '::' })).toBeUndefined()
    expect(resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: '[::]' })).toBeUndefined()
    expect(
      resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: '100.110.82.11 extra' })
    ).toBeUndefined()
  })
})
