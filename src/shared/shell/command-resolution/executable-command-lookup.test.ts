import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { isRunnableCommand, isRunnableCommandAsync } from './cli-fs-reads'
import { resolveExecutableCommandAsync } from './node-cli-command-async-resolution'
import {
  executableCommandLookup,
  isSpawnableCommand,
  resolveExecutableCommand,
  type ResolveCommandOptions
} from './node-cli-command-resolution'

function runExecutableLookup(
  command: string,
  options: ResolveCommandOptions,
  runnablePaths: readonly string[]
): { result: string | null; probed: string[] } {
  const runnable = new Set(runnablePaths)
  const probed: string[] = []
  const generator = executableCommandLookup(command, options)
  let step = generator.next()
  while (!step.done) {
    if (step.value.kind !== 'runnable') {
      throw new Error(`Unexpected fs read kind: ${step.value.kind}`)
    }
    probed.push(step.value.path)
    step = generator.next(runnable.has(step.value.path))
  }
  return { result: step.value, probed }
}

describe('executableCommandLookup', () => {
  it('resolves Windows executable extensions for extensionless absolute overrides', () => {
    const { result, probed } = runExecutableLookup(
      'C:\\Users\\alice\\.local\\bin\\claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      ['C:\\Users\\alice\\.local\\bin\\claude.exe']
    )

    expect(result).toBe('C:\\Users\\alice\\.local\\bin\\claude.exe')
    expect(result !== null && isSpawnableCommand('win32', result)).toBe(true)
    expect(probed).toEqual([
      'C:\\Users\\alice\\.local\\bin\\claude.cmd',
      'C:\\Users\\alice\\.local\\bin\\claude.exe'
    ])
  })

  it('prefers .cmd over an extensionless POSIX shim for tilde-prefixed Windows overrides', () => {
    const { result, probed } = runExecutableLookup(
      '~\\AppData\\Roaming\\npm\\claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      [
        'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude',
        'C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.cmd'
      ]
    )

    expect(result).toBe('C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.cmd')
    expect(result !== null && isSpawnableCommand('win32', result)).toBe(true)
    expect(probed).toEqual(['C:\\Users\\alice\\AppData\\Roaming\\npm\\claude.cmd'])
  })

  it('handles forward-slash, UNC, directory, and drive-relative Windows paths safely', () => {
    const forwardSlash = runExecutableLookup(
      'C:/Users/alice/.local/bin/claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      ['C:/Users/alice/.local/bin/claude.exe']
    )
    expect(forwardSlash.result).toBe('C:/Users/alice/.local/bin/claude.exe')

    const unc = runExecutableLookup(
      '\\\\server\\share\\bin\\claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice' },
      ['\\\\server\\share\\bin\\claude.cmd']
    )
    expect(unc.result).toBe('\\\\server\\share\\bin\\claude.cmd')

    for (const dirLike of [
      'C:\\Users\\alice\\bin\\',
      'C:\\Users\\alice\\bin\\.',
      '\\\\server\\share',
      '~\\'
    ]) {
      const res = runExecutableLookup(
        dirLike,
        { platform: 'win32', homePath: 'C:\\Users\\alice' },
        [`${dirLike}.cmd`, 'C:\\Users\\alice.cmd']
      )
      expect(res.result).toBeNull()
      expect(res.probed.every((p) => !p.endsWith('.cmd'))).toBe(true)
    }

    const driveRelative = runExecutableLookup(
      'C:claude',
      { platform: 'win32', homePath: 'C:\\Users\\alice', pathEnv: 'C:\\bin' },
      ['C:\\bin\\C:claude.cmd']
    )
    expect(driveRelative.result).toBeNull()
    expect(driveRelative.probed).toEqual([])
  })
})

function writeExecutableFile(
  dir: string,
  name: string,
  content: string | Uint8Array,
  mode = 0o755
): string {
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, name)
  writeFileSync(filePath, content)
  chmodSync(filePath, mode)
  return filePath
}

function buildSyntheticElf(options: {
  bits: 32 | 64
  endian: 'le' | 'be'
  interp: string | Uint8Array
  interpOffset?: number
  phoff?: number
}): Buffer {
  const { bits, endian, interp } = options
  const is64 = bits === 64
  const le = endian === 'le'
  const headerSize = is64 ? 64 : 52
  const phentsize = is64 ? 56 : 32
  const phoff = options.phoff ?? headerSize
  const interpBytes =
    typeof interp === 'string'
      ? Buffer.from(`${interp}\0`, 'utf8')
      : Buffer.concat([interp, Buffer.from([0])])
  const interpOffset = options.interpOffset ?? phoff + phentsize
  const totalSize = Math.max(phoff + phentsize, interpOffset + interpBytes.length)
  const buf = Buffer.alloc(totalSize)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)

  buf[0] = 0x7f
  buf[1] = 0x45
  buf[2] = 0x4c
  buf[3] = 0x46
  buf[4] = is64 ? 2 : 1
  buf[5] = le ? 1 : 2
  buf[6] = 1

  if (is64) {
    view.setBigUint64(32, BigInt(phoff), le)
    view.setUint16(54, phentsize, le)
    view.setUint16(56, 1, le)
    view.setUint32(phoff, 3, le)
    view.setBigUint64(phoff + 8, BigInt(interpOffset), le)
    view.setBigUint64(phoff + 32, BigInt(interpBytes.length), le)
  } else {
    view.setUint32(28, phoff, le)
    view.setUint16(42, phentsize, le)
    view.setUint16(44, 1, le)
    view.setUint32(phoff, 3, le)
    view.setUint32(phoff + 4, interpOffset, le)
    view.setUint32(phoff + 16, interpBytes.length, le)
  }

  interpBytes.copy(buf, interpOffset)
  return buf
}

describe.skipIf(process.platform === 'win32')('POSIX interpreter and ELF loader validation', () => {
  it('skips a script with a missing fixed shebang interpreter and picks the next working PATH entry', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-exec-interp-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const brokenDir = join(root, 'broken')
    const workingDir = join(root, 'working')
    writeExecutableFile(brokenDir, 'demo-agent', '#!/nonexistent/interp\nexit 0\n')
    const working = writeExecutableFile(workingDir, 'demo-agent', '#!/bin/sh\nexit 0\n')

    const options: ResolveCommandOptions = {
      platform: process.platform,
      homePath: root,
      pathEnv: `${brokenDir}${delimiter}${workingDir}`
    }

    expect(resolveExecutableCommand('demo-agent', options)).toBe(working)
    await expect(resolveExecutableCommandAsync('demo-agent', options)).resolves.toBe(working)
  })

  it('rejects a script with a CRLF shebang line ending', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-exec-crlf-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const crlfScript = writeExecutableFile(root, 'crlf-agent', '#!/bin/sh\r\nexit 0\n')

    expect(isRunnableCommand(process.platform, crlfScript)).toBe(false)
    await expect(isRunnableCommandAsync(process.platform, crlfScript)).resolves.toBe(false)
  })

  it('rejects ELF binaries with a missing PT_INTERP loader (including past 4 KB) and accepts existing loaders', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-exec-elf-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const missingElf64Le = writeExecutableFile(
      root,
      'missing-64-le',
      buildSyntheticElf({
        bits: 64,
        endian: 'le',
        interp: '/nonexistent/ld-linux-x86-64.so.2'
      })
    )
    const missingElf64Past4k = writeExecutableFile(
      root,
      'missing-64-past-4k',
      buildSyntheticElf({
        bits: 64,
        endian: 'le',
        interp: '/nonexistent/ld-musl-x86_64.so.1',
        interpOffset: 8192
      })
    )
    const missingElf32Be = writeExecutableFile(
      root,
      'missing-32-be',
      buildSyntheticElf({
        bits: 32,
        endian: 'be',
        interp: '/nonexistent/ld.so.1'
      })
    )
    const validElf64Le = writeExecutableFile(
      root,
      'valid-64-le',
      buildSyntheticElf({
        bits: 64,
        endian: 'le',
        interp: '/bin/sh'
      })
    )
    const validElf32Be = writeExecutableFile(
      root,
      'valid-32-be',
      buildSyntheticElf({
        bits: 32,
        endian: 'be',
        interp: '/bin/sh',
        interpOffset: 8192
      })
    )

    for (const broken of [missingElf64Le, missingElf64Past4k, missingElf32Be]) {
      expect(isRunnableCommand(process.platform, broken)).toBe(false)
      await expect(isRunnableCommandAsync(process.platform, broken)).resolves.toBe(false)
    }
    for (const valid of [validElf64Le, validElf32Be]) {
      expect(isRunnableCommand(process.platform, valid)).toBe(true)
      await expect(isRunnableCommandAsync(process.platform, valid)).resolves.toBe(true)
    }
  })

  it('still accepts #!/usr/bin/env scripts when /usr/bin/env exists', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-exec-env-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const envScript = writeExecutableFile(
      root,
      'env-agent',
      '#!/usr/bin/env nonexistent-tool\nexit 0\n'
    )

    expect(isRunnableCommand(process.platform, envScript)).toBe(true)
    await expect(isRunnableCommandAsync(process.platform, envScript)).resolves.toBe(true)
  })

  it('fails open on oversized shebangs, unrecognized headers, and execute-only files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-exec-failopen-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const nonElf = writeExecutableFile(root, 'non-elf', Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0]))
    const truncatedElf = writeExecutableFile(
      root,
      'truncated-elf',
      Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1, 0])
    )
    const corruptPhdr = buildSyntheticElf({
      bits: 64,
      endian: 'le',
      interp: '/nonexistent/ld.so'
    })
    // Set p_filesz to an absurdly large value so bounds checks bail out without allocating.
    new DataView(corruptPhdr.buffer, corruptPhdr.byteOffset, corruptPhdr.byteLength).setBigUint64(
      64 + 32,
      0xffffffffn,
      true
    )
    const corruptElfFile = writeExecutableFile(root, 'corrupt-elf', corruptPhdr)

    const limit = process.platform === 'darwin' ? 512 : 256
    const longScript = writeExecutableFile(
      root,
      'long-script',
      `${'#!/nonexistent/interp'.padEnd(limit, 'x')}\nexit 0\n`
    )

    for (const candidate of [nonElf, truncatedElf, corruptElfFile, longScript]) {
      expect(isRunnableCommand(process.platform, candidate)).toBe(true)
      await expect(isRunnableCommandAsync(process.platform, candidate)).resolves.toBe(true)
    }

    if (process.getuid?.() !== 0) {
      const execOnly = writeExecutableFile(
        root,
        'exec-only',
        '#!/nonexistent/interp\nexit 0\n',
        0o111
      )
      expect(isRunnableCommand(process.platform, execOnly)).toBe(true)
      await expect(isRunnableCommandAsync(process.platform, execOnly)).resolves.toBe(true)
    }
  })

  it('accepts a working script or ELF whose interpreter path contains a non-UTF-8 byte', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-exec-nonutf8-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))

    const interpPath = Buffer.concat([Buffer.from(`${root}/interp-`), Buffer.from([0xff])])
    if (process.platform === 'linux') {
      symlinkSync('/bin/sh', interpPath)
    }
    const script = writeExecutableFile(
      root,
      'nonutf8-shebang',
      Buffer.concat([Buffer.from('#!'), interpPath, Buffer.from('\nexit 0\n')])
    )
    const elf = writeExecutableFile(
      root,
      'nonutf8-elf',
      buildSyntheticElf({
        bits: 64,
        endian: 'le',
        interp: Buffer.concat([Buffer.from(`${root}/ld-`), Buffer.from([0xff]), Buffer.from('.so')])
      })
    )

    expect(isRunnableCommand(process.platform, script)).toBe(true)
    await expect(isRunnableCommandAsync(process.platform, script)).resolves.toBe(true)
    expect(isRunnableCommand(process.platform, elf)).toBe(true)
    await expect(isRunnableCommandAsync(process.platform, elf)).resolves.toBe(true)
  })
})
