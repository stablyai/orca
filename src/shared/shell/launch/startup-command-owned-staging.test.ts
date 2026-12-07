import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { quoteStartupArg } from '../../agent-launch/startup/tui-agent-startup-shell'
import { stageOwnedStartupCommand } from './startup-command-owned-staging'
import { stageStartupCommand, discardStagedStartupCommand } from './startup-command-staging'

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  return {
    ...original,
    writeFileSync: vi.fn(original.writeFileSync),
    openSync: vi.fn(original.openSync),
    fstatSync: vi.fn(original.fstatSync),
    unlinkSync: vi.fn(original.unlinkSync),
    closeSync: vi.fn(original.closeSync)
  }
})
const originalFs = await vi.importActual<typeof fs>('node:fs')

describe.skipIf(process.platform === 'win32')('owned startup command custody', () => {
  let directory: string
  const stage = (command: string, shellPath = '/bin/bash') =>
    stageOwnedStartupCommand({ command, shellPath, directory })

  beforeEach(() => {
    vi.mocked(fs.writeFileSync).mockImplementation(originalFs.writeFileSync)
    vi.mocked(fs.openSync).mockImplementation(originalFs.openSync)
    vi.mocked(fs.fstatSync).mockImplementation(originalFs.fstatSync)
    vi.mocked(fs.unlinkSync).mockImplementation(originalFs.unlinkSync)
    vi.mocked(fs.closeSync).mockImplementation(originalFs.closeSync)
    directory = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "owned-start-'")))
  })
  afterEach(() => {
    fs.rmSync(directory, { recursive: true, force: true })
  })

  it.each([
    ['short ASCII', 'printf safe', false],
    ['below boundary', 'x'.repeat(511), false],
    ['terminator boundary', 'x'.repeat(512), true],
    ['above boundary', 'x'.repeat(513), true],
    ['MAX_CANON', 'x'.repeat(4096), true],
    ['UTF-8', '界'.repeat(171), true],
    ['tab', "printf '\t'", true],
    ['multiline', "printf 'first\nsecond'", true]
  ] as const)(
    '%s never sends a long or control-bearing body to the PTY',
    (_name, command, staged) => {
      const result = stage(command)
      expect(result.delivery).toBe(staged ? 'staged' : 'typed')
      expect(Buffer.byteLength(result.submission)).toBeLessThanOrEqual(512)
      expect(result.submission.endsWith('\r')).toBe(true)
      expect(
        Buffer.from(result.submission.slice(0, -1)).every((byte) => byte >= 32 && byte !== 127)
      ).toBe(true)
      if (staged) {
        expect(fs.statSync(result.scriptPath!).mode & 0o777).toBe(0o600)
        expect(fs.readFileSync(result.scriptPath!, 'utf8')).toBe(
          `command rm -f -- ${quoteStartupArg(result.scriptPath!, 'posix')} || return\n${command}\n`
        )
        expect(result.cleanup()).toBe('removed')
      } else {
        expect(result.submission).toBe(`${command}\r`)
      }
      expect(result.cleanup()).toBe(staged ? 'removed' : 'missing')
      expect(fs.readdirSync(directory)).toEqual([])
    }
  )

  it.each(['/bin/bash', ...(process.platform === 'darwin' ? ['/bin/zsh'] : [])])(
    '%s sources without a wrapper process and preserves long quoted UTF-8 argv',
    (shell) => {
      const values = [
        'quotes\'"$\\!',
        'first\nsecond\tthird\r\x1b[201~',
        '界'.repeat(450),
        ...['heartbeat', 'check', 'ask', 'ask_resume', 'worker_done', 'receipt'].map(
          (name) => `mcp_servers.orca_worker_lifecycle.tools.${name}.approval_mode="approve"`
        )
      ]
      const command = `printf '%s\\0' "$$" ${values.map((value) => quoteStartupArg(value, 'posix')).join(' ')}`
      const result = stage(command, shell)
      const output = execFileSync(
        shell,
        ['-c', `printf '%s\\0' "$$"; ${result.submission.slice(0, -1)}`],
        { encoding: 'utf8', timeout: 3000 }
      )
      const [parent, sourcedPid, ...received] = output.split('\0')
      expect(sourcedPid).toBe(parent)
      expect(received).toEqual([...values, ''])
      expect(fs.existsSync(result.scriptPath!)).toBe(false)
      expect(result.cleanup()).toBe('missing')
    }
  )

  it('fails closed if self-removal fails before the agent body', () => {
    const result = stage(`printf MUST_NOT_RUN; ${'#'.repeat(600)}`)
    const output = execFileSync(
      '/bin/bash',
      ['-c', `command() { return 1; }; ${result.submission.slice(0, -1)}; printf stopped`],
      { encoding: 'utf8', timeout: 3000 }
    )
    expect(output).toBe('stopped')
    expect(fs.existsSync(result.scriptPath!)).toBe(true)
    expect(result.cleanup()).toBe('removed')
  })

  it('keeps the normal launch fallback unchanged while the owned path refuses creation failure', () => {
    vi.mocked(fs.openSync).mockImplementationOnce(() => {
      throw new Error('private details')
    })
    expect(() => stage('x'.repeat(600))).toThrow('worker_lifecycle_startup_staging_failed')
    expect(fs.readdirSync(directory)).toEqual([])
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => {
      throw new Error('fixture refusal')
    })
    const ordinary = stageStartupCommand({
      command: 'x'.repeat(600),
      shellPath: '/bin/bash',
      directory,
      platform: 'darwin'
    })
    expect(ordinary.delivery).toBe('typed-after-stage-failed')
    expect(ordinary.command).toBe('x'.repeat(600))
    discardStagedStartupCommand(ordinary)
  })

  it('cleans its partially written file after a write failure', () => {
    vi.mocked(fs.writeFileSync).mockImplementationOnce((file) => {
      originalFs.writeFileSync(file, 'partial')
      throw new Error('fixture write failure')
    })
    expect(() => stage('x'.repeat(600))).toThrow('worker_lifecycle_startup_staging_failed')
    expect(fs.readdirSync(directory)).toEqual([])
  })

  it('reports unknown after partial-write cleanup failure, without retrying another filename', () => {
    vi.mocked(fs.writeFileSync).mockImplementationOnce((file) => {
      originalFs.writeFileSync(file, 'partial')
      throw new Error('private write details')
    })
    vi.mocked(fs.unlinkSync).mockImplementationOnce(() => {
      throw new Error('private unlink details')
    })
    let failure: unknown
    try {
      stage('x'.repeat(600))
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({
      message: 'worker_lifecycle_startup_staging_failed',
      cleanupStatus: 'unknown'
    })
    expect(fs.readdirSync(directory)).toHaveLength(1)
    const fd = vi.mocked(fs.openSync).mock.results.at(-1)!.value
    expect(() => originalFs.fstatSync(fd)).toThrow()
  })

  it('closes an unidentifiable created file without claiming cleanup', () => {
    vi.mocked(fs.fstatSync).mockImplementationOnce(() => {
      throw new Error('fixture stat failure')
    })
    let failure: unknown
    try {
      stage('x'.repeat(600))
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({
      message: 'worker_lifecycle_startup_staging_failed',
      cleanupStatus: 'unknown'
    })
    expect(fs.readdirSync(directory)).toHaveLength(1)
    const fd = vi.mocked(fs.openSync).mock.results.at(-1)!.value
    expect(() => originalFs.fstatSync(fd)).toThrow()
  })

  it('latches cleanup failure and closes its held inode without retrying', () => {
    const result = stage('x'.repeat(600))
    const fd = vi.mocked(fs.openSync).mock.results.at(-1)!.value
    vi.mocked(fs.unlinkSync).mockImplementationOnce(() => {
      throw new Error('fixture unlink refusal')
    })
    expect(result.cleanup()).toBe('unknown')
    expect(() => originalFs.fstatSync(fd)).toThrow()
    expect(result.cleanup()).toBe('unknown')
    expect(fs.existsSync(result.scriptPath!)).toBe(true)
  })

  it('does not remove an existing filename or symlink on exclusive-create failure', () => {
    let path = ''
    const unrelated = join(directory, 'unrelated')
    fs.writeFileSync(unrelated, 'unchanged')
    vi.mocked(fs.openSync).mockImplementationOnce((target, flags, mode) => {
      if (typeof target !== 'string') {
        throw new Error('Expected owned path string')
      }
      path = target
      fs.symlinkSync(unrelated, path)
      return originalFs.openSync(target, flags, mode)
    })
    expect(() => stage('x'.repeat(600))).toThrow('worker_lifecycle_startup_staging_failed')
    expect(fs.lstatSync(path).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(unrelated, 'utf8')).toBe('unchanged')
  })

  it('does not remove a replacement file or directory', () => {
    const first = stage('x'.repeat(600))
    const moved = `${first.scriptPath}.old`
    fs.renameSync(first.scriptPath!, moved)
    fs.writeFileSync(first.scriptPath!, 'replacement')
    expect(first.cleanup()).toBe('unknown')
    expect(fs.readFileSync(first.scriptPath!, 'utf8')).toBe('replacement')
    const second = stage('y'.repeat(600))
    fs.renameSync(directory, `${directory}.old`)
    fs.mkdirSync(directory, { mode: 0o700 })
    try {
      expect(second.cleanup()).toBe('unknown')
      expect(fs.existsSync(join(`${directory}.old`, second.scriptPath!.split('/').pop()!))).toBe(
        true
      )
    } finally {
      fs.rmSync(`${directory}.old`, { recursive: true, force: true })
    }
  })

  it('latches unknown and never reauthorizes a moved file after the path returns', () => {
    const result = stage('x'.repeat(600))
    const moved = `${result.scriptPath}.moved`
    fs.renameSync(result.scriptPath!, moved)
    expect(result.cleanup()).toBe('unknown')
    fs.renameSync(moved, result.scriptPath!)
    expect(result.cleanup()).toBe('unknown')
    expect(fs.existsSync(result.scriptPath!)).toBe(true)
  })

  it('never cleans an unrelated name after a successful cleanup', () => {
    const result = stage('x'.repeat(600))
    expect(result.cleanup()).toBe('removed')
    fs.writeFileSync(result.scriptPath!, 'unrelated replacement')
    expect(result.cleanup()).toBe('removed')
    expect(fs.readFileSync(result.scriptPath!, 'utf8')).toBe('unrelated replacement')
  })

  it('rejects untrusted directory shape, NUL and oversized quoted invocation without writing', () => {
    expect(() => stage('a\0b')).toThrow('worker_lifecycle_startup_staging_failed')
    fs.chmodSync(directory, 0o777)
    expect(() => stage('x'.repeat(600))).toThrow('worker_lifecycle_startup_staging_failed')
    fs.chmodSync(directory, 0o700)
    const linked = join(directory, 'link')
    fs.symlinkSync(directory, linked)
    expect(() =>
      stageOwnedStartupCommand({
        command: 'x'.repeat(600),
        shellPath: '/bin/bash',
        directory: linked
      })
    ).toThrow('worker_lifecycle_startup_staging_failed')
    const long = join(directory, ...Array.from({ length: 5 }, () => "'".repeat(80)))
    fs.mkdirSync(long, { recursive: true, mode: 0o700 })
    expect(() =>
      stageOwnedStartupCommand({ command: 'x'.repeat(600), shellPath: '/bin/zsh', directory: long })
    ).toThrow('worker_lifecycle_startup_staging_failed')
    expect(fs.readdirSync(long)).toEqual([])
  })
})
