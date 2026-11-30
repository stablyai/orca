import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveWithAsyncCliFsReads } from './cli-fs-reads'
import { resolveCliCommand } from './node-cli-command-resolution'

const roots: string[] = []

function binDir(name: string, programs: string[]): string {
  const root = roots[0] ?? mkdtempSync(join(tmpdir(), 'cli-fs-replay-'))
  roots[0] = root
  const dir = join(root, name)
  mkdirSync(dir, { recursive: true })
  for (const program of programs) {
    const path = join(dir, program)
    writeFileSync(path, '#!/bin/sh\n')
    chmodSync(path, 0o755)
  }
  return dir
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('resolveWithAsyncCliFsReads', () => {
  it('answers a synchronous lookup exactly as the synchronous walk does, without its reads', async () => {
    const first = binDir('first', ['other'])
    const second = binDir('second', ['agent'])
    const third = binDir('third', ['agent'])
    const options = { pathEnv: [first, second, third].join(delimiter), homePath: first }
    const expected = resolveCliCommand('agent', options)
    const replayed = await resolveWithAsyncCliFsReads(() => resolveCliCommand('agent', options))
    expect(expected).toBe(join(second, 'agent'))
    expect(replayed).toBe(expected)
    // Outside a replay the synchronous walk is unchanged.
    expect(resolveCliCommand('agent', options)).toBe(expected)
  })

  it('keeps a miss a miss', async () => {
    const empty = binDir('empty', [])
    const options = { pathEnv: empty, homePath: empty }
    expect(await resolveWithAsyncCliFsReads(() => resolveCliCommand('absent-cli', options))).toBe(
      resolveCliCommand('absent-cli', options)
    )
  })
})
