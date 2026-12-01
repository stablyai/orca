import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_BOUNDED_CLI_FILE_READ_BYTES,
  resolveWithAsyncCliFsReads,
  runCliFsReadsAsync,
  type CliFsReads
} from './cli-fs-reads'
import { resolveCliCommand, resolveCliCommands } from './node-cli-command-resolution'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function binDir(name: string, files: string[]): string {
  const dir = join(tempDir('orca-cli-reads-'), name)
  mkdirSync(dir, { recursive: true })
  for (const file of files) {
    const target = join(dir, file)
    writeFileSync(target, '#!/bin/sh\nexit 0\n')
    chmodSync(target, 0o755)
  }
  return dir
}

function* readFileGenerator(path: string): CliFsReads<string | null> {
  const contents = yield { kind: 'file', path }
  return typeof contents === 'string' ? contents : null
}

describe('runCliFsReadsAsync', () => {
  it('enforces opt-in maxFileBytes while keeping default callers unbounded', async () => {
    const dir = tempDir('orca-cli-bounded-')
    const file = join(dir, 'alias')
    const content = 'x'.repeat(256)
    writeFileSync(file, content, 'utf8')

    expect(await runCliFsReadsAsync(readFileGenerator(file))).toBe(content)
    expect(await runCliFsReadsAsync(readFileGenerator(file), { maxFileBytes: 256 })).toBe(content)
    expect(await runCliFsReadsAsync(readFileGenerator(file), { maxFileBytes: 100 })).toBeNull()
    expect(
      await runCliFsReadsAsync(readFileGenerator(file), {
        maxFileBytes: DEFAULT_BOUNDED_CLI_FILE_READ_BYTES
      })
    ).toBe(content)
  })

  it('rejects immediately when aborted before or between reads', async () => {
    const dir = tempDir('orca-cli-abort-')
    const file = join(dir, 'alias')
    writeFileSync(file, 'v22.0.0\n', 'utf8')

    const alreadyAborted = new AbortController()
    alreadyAborted.abort(new Error('cancelled before start'))
    await expect(
      runCliFsReadsAsync(readFileGenerator(file), { signal: alreadyAborted.signal })
    ).rejects.toThrow('cancelled before start')

    function* zeroYield(): CliFsReads<string | null> {
      if (!alreadyAborted.signal.aborted) {
        yield { kind: 'file', path: file }
      }
      return 'should-not-run'
    }
    await expect(
      runCliFsReadsAsync(zeroYield(), { signal: alreadyAborted.signal })
    ).rejects.toThrow('cancelled before start')

    const midWalk = new AbortController()
    let yielded = 0
    function* twoReads(): CliFsReads<string | null> {
      yielded += 1
      yield { kind: 'file', path: file }
      midWalk.abort(new Error('cancelled mid walk'))
      yielded += 1
      const second = yield { kind: 'file', path: file }
      return typeof second === 'string' ? second : null
    }
    await expect(runCliFsReadsAsync(twoReads(), { signal: midWalk.signal })).rejects.toThrow(
      'cancelled mid walk'
    )
    expect(yielded).toBe(2)
  })
})

describe.skipIf(process.platform === 'win32')('resolveWithAsyncCliFsReads', () => {
  it('returns the same first runnable PATH entry as synchronous lookup', async () => {
    const first = binDir('first', ['other'])
    const second = binDir('second', ['agent'])
    const third = binDir('third', ['agent'])
    const options = { pathEnv: [first, second, third].join(delimiter), homePath: first }
    const expected = join(second, 'agent')
    const replayed = await resolveWithAsyncCliFsReads(() => resolveCliCommand('agent', options))
    expect(replayed).toBe(expected)
    expect(resolveCliCommand('agent', options)).toBe(expected)
  })

  it('keeps a miss a miss and respects abort signal', async () => {
    const empty = binDir('empty', [])
    const options = { pathEnv: empty, homePath: empty }
    expect(await resolveWithAsyncCliFsReads(() => resolveCliCommand('absent-cli', options))).toBe(
      resolveCliCommand('absent-cli', options)
    )

    const controller = new AbortController()
    controller.abort(new Error('aborted replay'))
    await expect(
      resolveWithAsyncCliFsReads(() => resolveCliCommand('absent-cli', options), {
        signal: controller.signal
      })
    ).rejects.toThrow('aborted replay')
  })

  it('settles finite multi-command lookups exceeding 64 hits', async () => {
    const names = Array.from({ length: 65 }, (_, index) => `tool-${index}`)
    const dir = binDir('many', names)
    const options = { pathEnv: dir, homePath: dir }
    const expected = resolveCliCommands(names, options)
    const actual = await resolveWithAsyncCliFsReads(() => resolveCliCommands(names, options))
    expect(actual).toEqual(expected)
    expect(actual.size).toBe(65)
  })
})
