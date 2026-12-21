import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readPersistedRuntimeBindHost, resolveQuiboRuntimeBindHost } from './runtime-bind-host'

const has =
  (...ips: string[]) =>
  () =>
    new Set(ips)

describe('resolveQuiboRuntimeBindHost', () => {
  it('returns undefined when unset or blank', async () => {
    expect(await resolveQuiboRuntimeBindHost({})).toBeUndefined()
    expect(await resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: '   ' })).toBeUndefined()
  })

  it('returns a local tailnet or loopback IP from env', async () => {
    expect(
      await resolveQuiboRuntimeBindHost(
        { QUIBO_RUNTIME_BIND_HOST: ' 100.110.82.11 ' },
        undefined,
        has('100.110.82.11')
      )
    ).toBe('100.110.82.11')
    expect(
      await resolveQuiboRuntimeBindHost({ QUIBO_RUNTIME_BIND_HOST: '127.0.0.1' }, undefined, has())
    ).toBe('127.0.0.1')
  })

  it('rejects wildcard binds and whitespace', async () => {
    for (const v of ['0.0.0.0', '::', '[::]', '100.110.82.11 extra']) {
      expect(
        await resolveQuiboRuntimeBindHost(
          { QUIBO_RUNTIME_BIND_HOST: v },
          undefined,
          has('100.110.82.11')
        )
      ).toBeUndefined()
    }
  })

  it('reads the persisted setting and falls back to loopback when the IP is not up yet', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'quibo-bind-'))
    writeFileSync(
      join(dir, 'quibo-settings.json'),
      JSON.stringify({ runtimeBindHost: '100.110.82.11' })
    )
    expect(await readPersistedRuntimeBindHost(dir)).toBe('100.110.82.11')
    expect(await resolveQuiboRuntimeBindHost({}, dir, has('100.110.82.11'))).toBe('100.110.82.11')
    expect(await resolveQuiboRuntimeBindHost({}, dir, has())).toBe('127.0.0.1')
  })

  it('ignores a persisted wildcard', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'quibo-bind-'))
    writeFileSync(join(dir, 'quibo-settings.json'), JSON.stringify({ runtimeBindHost: '0.0.0.0' }))
    expect(await resolveQuiboRuntimeBindHost({}, dir, has('0.0.0.0'))).toBeUndefined()
  })
})
