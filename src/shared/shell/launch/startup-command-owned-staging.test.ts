import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as promises from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { quoteStartupArg } from '../../agent-launch/startup/tui-agent-startup-shell'
import { stageOwnedStartupCommand } from './startup-command-owned-staging'
import { stageStartupCommand, discardStagedStartupCommand } from './startup-command-staging'

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  return { ...original, writeFileSync: vi.fn(original.writeFileSync) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof promises>()
  return { ...original, open: vi.fn(original.open), unlink: vi.fn(original.unlink) }
})
const originalFs = await vi.importActual<typeof fs>('node:fs')
const originalPromises = await vi.importActual<typeof promises>('node:fs/promises')

describe.skipIf(process.platform === 'win32')('owned startup command custody', () => {
  let directory: string
  let opened: FileHandle[]
  let configureFile: (file: FileHandle) => void
  const stage = (command: string, shellPath = '/bin/bash') =>
    stageOwnedStartupCommand({ command, shellPath, directory, isCurrent: () => true })

  beforeEach(() => {
    opened = []
    configureFile = () => {}
    vi.mocked(fs.writeFileSync).mockImplementation(originalFs.writeFileSync)
    vi.mocked(promises.unlink).mockImplementation(originalPromises.unlink)
    vi.mocked(promises.open).mockImplementation(async (...args) => {
      const file = await originalPromises.open(...args)
      opened.push(file)
      configureFile(file)
      return file
    })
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
    async (_name, command, staged) => {
      const result = await stage(command)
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
        expect(await result.cleanup()).toBe('removed')
      } else {
        expect(result.submission).toBe(`${command}\r`)
      }
      expect(await result.cleanup()).toBe(staged ? 'removed' : 'missing')
      expect(fs.readdirSync(directory)).toEqual([])
    }
  )

  it.each(['/bin/bash', ...(process.platform === 'darwin' ? ['/bin/zsh'] : [])])(
    '%s sources without a wrapper process and preserves long quoted UTF-8 argv',
    async (shell) => {
      const values = [
        'quotes\'"$\\!',
        'first\nsecond\tthird\r\x1b[201~',
        '界'.repeat(450),
        ...['heartbeat', 'check', 'ask', 'ask_resume', 'worker_done', 'receipt'].map(
          (name) => `mcp_servers.orca_worker_lifecycle.tools.${name}.approval_mode="approve"`
        )
      ]
      const command = `printf '%s\\0' "$$" ${values.map((value) => quoteStartupArg(value, 'posix')).join(' ')}`
      const result = await stage(command, shell)
      const output = execFileSync(
        shell,
        ['-c', `printf '%s\\0' "$$"; ${result.submission.slice(0, -1)}`],
        { encoding: 'utf8', timeout: 3000 }
      )
      const [parent, sourcedPid, ...received] = output.split('\0')
      expect(sourcedPid).toBe(parent)
      expect(received).toEqual([...values, ''])
      expect(fs.existsSync(result.scriptPath!)).toBe(false)
      expect(await result.cleanup()).toBe('missing')
    }
  )

  it('fails closed if self-removal fails before the agent body', async () => {
    const result = await stage(`printf MUST_NOT_RUN; ${'#'.repeat(600)}`)
    const output = execFileSync(
      '/bin/bash',
      ['-c', `command() { return 1; }; ${result.submission.slice(0, -1)}; printf stopped`],
      { encoding: 'utf8', timeout: 3000 }
    )
    expect(output).toBe('stopped')
    expect(fs.existsSync(result.scriptPath!)).toBe(true)
    expect(await result.cleanup()).toBe('removed')
  })

  it('keeps the normal launch fallback unchanged while the owned path refuses creation failure', async () => {
    vi.mocked(promises.open).mockRejectedValueOnce(new Error('private details'))
    await expect(stage('x'.repeat(600))).rejects.toThrow('worker_lifecycle_startup_staging_failed')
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

  it('cleans its partially written file after a write failure', async () => {
    configureFile = (file) => {
      const write = file.writeFile.bind(file)
      vi.spyOn(file, 'writeFile').mockImplementationOnce(async () => {
        await write('partial')
        throw new Error('fixture write failure')
      })
    }
    await expect(stage('x'.repeat(600))).rejects.toThrow('worker_lifecycle_startup_staging_failed')
    expect(fs.readdirSync(directory)).toEqual([])
  })

  it('reports unknown after partial-write cleanup failure, without retrying another filename', async () => {
    configureFile = (file) => {
      const write = file.writeFile.bind(file)
      vi.spyOn(file, 'writeFile').mockImplementationOnce(async () => {
        await write('partial')
        throw new Error('private write details')
      })
    }
    vi.mocked(promises.unlink).mockRejectedValueOnce(new Error('private unlink details'))
    let failure: unknown
    try {
      await stage('x'.repeat(600))
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({
      message: 'worker_lifecycle_startup_staging_failed',
      cleanupStatus: 'unknown'
    })
    expect(fs.readdirSync(directory)).toHaveLength(1)
    const fd = opened.at(-1)!.fd
    expect(() => originalFs.fstatSync(fd)).toThrow()
  })

  it('closes an unidentifiable created file without claiming cleanup', async () => {
    configureFile = (file) => {
      vi.spyOn(file, 'stat').mockRejectedValueOnce(new Error('fixture stat failure'))
    }
    let failure: unknown
    try {
      await stage('x'.repeat(600))
    } catch (error) {
      failure = error
    }
    expect(failure).toMatchObject({
      message: 'worker_lifecycle_startup_staging_failed',
      cleanupStatus: 'unknown'
    })
    expect(fs.readdirSync(directory)).toHaveLength(1)
    const fd = opened.at(-1)!.fd
    expect(() => originalFs.fstatSync(fd)).toThrow()
  })

  it('latches cleanup failure and closes its held inode without retrying', async () => {
    const result = await stage('x'.repeat(600))
    const fd = opened.at(-1)!.fd
    vi.mocked(promises.unlink).mockRejectedValueOnce(new Error('fixture unlink refusal'))
    expect(await result.cleanup()).toBe('unknown')
    expect(() => originalFs.fstatSync(fd)).toThrow()
    expect(await result.cleanup()).toBe('unknown')
    expect(fs.existsSync(result.scriptPath!)).toBe(true)
  })

  it('does not remove an existing filename or symlink on exclusive-create failure', async () => {
    let path = ''
    const unrelated = join(directory, 'unrelated')
    fs.writeFileSync(unrelated, 'unchanged')
    vi.mocked(promises.open).mockImplementationOnce(async (target, flags, mode) => {
      if (typeof target !== 'string') {
        throw new Error('Expected owned path string')
      }
      path = target
      fs.symlinkSync(unrelated, path)
      return originalPromises.open(target, flags, mode)
    })
    await expect(stage('x'.repeat(600))).rejects.toThrow('worker_lifecycle_startup_staging_failed')
    expect(fs.lstatSync(path).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(unrelated, 'utf8')).toBe('unchanged')
  })

  it('does not remove a replacement file or directory', async () => {
    const first = await stage('x'.repeat(600))
    const moved = `${first.scriptPath}.old`
    fs.renameSync(first.scriptPath!, moved)
    fs.writeFileSync(first.scriptPath!, 'replacement')
    expect(await first.cleanup()).toBe('unknown')
    expect(fs.readFileSync(first.scriptPath!, 'utf8')).toBe('replacement')
    const second = await stage('y'.repeat(600))
    fs.renameSync(directory, `${directory}.old`)
    fs.mkdirSync(directory, { mode: 0o700 })
    try {
      expect(await second.cleanup()).toBe('unknown')
      expect(fs.existsSync(join(`${directory}.old`, second.scriptPath!.split('/').pop()!))).toBe(
        true
      )
    } finally {
      fs.rmSync(`${directory}.old`, { recursive: true, force: true })
    }
  })

  it('latches unknown and never reauthorizes a moved file after the path returns', async () => {
    const result = await stage('x'.repeat(600))
    const moved = `${result.scriptPath}.moved`
    fs.renameSync(result.scriptPath!, moved)
    expect(await result.cleanup()).toBe('unknown')
    fs.renameSync(moved, result.scriptPath!)
    expect(await result.cleanup()).toBe('unknown')
    expect(fs.existsSync(result.scriptPath!)).toBe(true)
  })

  it('never cleans an unrelated name after a successful cleanup', async () => {
    const result = await stage('x'.repeat(600))
    expect(await result.cleanup()).toBe('removed')
    fs.writeFileSync(result.scriptPath!, 'unrelated replacement')
    expect(await result.cleanup()).toBe('removed')
    expect(fs.readFileSync(result.scriptPath!, 'utf8')).toBe('unrelated replacement')
  })

  it('rejects untrusted directory shape, NUL and oversized quoted invocation without writing', async () => {
    await expect(stage('a\0b')).rejects.toThrow('worker_lifecycle_startup_staging_failed')
    fs.chmodSync(directory, 0o777)
    await expect(stage('x'.repeat(600))).rejects.toThrow('worker_lifecycle_startup_staging_failed')
    fs.chmodSync(directory, 0o700)
    const linked = join(directory, 'link')
    fs.symlinkSync(directory, linked)
    await expect(
      stageOwnedStartupCommand({
        command: 'x'.repeat(600),
        shellPath: '/bin/bash',
        directory: linked,
        isCurrent: () => true
      })
    ).rejects.toThrow('worker_lifecycle_startup_staging_failed')
    const long = join(directory, ...Array.from({ length: 5 }, () => "'".repeat(80)))
    fs.mkdirSync(long, { recursive: true, mode: 0o700 })
    await expect(
      stageOwnedStartupCommand({
        command: 'x'.repeat(600),
        shellPath: '/bin/zsh',
        directory: long,
        isCurrent: () => true
      })
    ).rejects.toThrow('worker_lifecycle_startup_staging_failed')
    expect(fs.readdirSync(long)).toEqual([])
  })
})
