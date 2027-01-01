import { closeSync, openSync, readSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { release } from 'node:os'

const NATIVE_EXECUTABLE_MAGIC = [
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0xcf, 0xfa, 0xed, 0xfe], // Mach-O 64-bit
  [0xce, 0xfa, 0xed, 0xfe], // Mach-O 32-bit
  [0xca, 0xfe, 0xba, 0xbe], // Mach-O universal
  [0x4d, 0x5a] // Windows PE
]

export const NATIVE_EXECUTABLE_HEAD_BYTES = 4

export function hasNativeExecutableMagic(head: Uint8Array): boolean {
  return NATIVE_EXECUTABLE_MAGIC.some(
    (magic) => head.length >= magic.length && magic.every((byte, index) => head[index] === byte)
  )
}

const INTERPRETER_HEAD_BYTES = 4096
const LINUX_SHEBANG_BYTES =
  process.platform === 'linux' && /^(?:[0-4]\.|5\.0\.)/.test(release()) ? 128 : 256
const MAX_ELF_PHDR_TABLE_BYTES = 65536
const MAX_ELF_INTERP_BYTES = 4096
const ELF_PT_INTERP = 3

type FileSliceRequest = { offset: number; length: number }

function readSafeUint64(view: DataView, offset: number, littleEndian: boolean): number | null {
  const value = view.getBigUint64(offset, littleEndian)
  return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : null
}

function decodeAbsoluteUtf8Path(bytes: Uint8Array): string | null {
  if (bytes.length === 0 || bytes[0] !== 0x2f) {
    return null
  }
  const slice = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const decoded = slice.toString('utf8')
  return Buffer.from(decoded, 'utf8').equals(slice) ? decoded : null
}

function parseShebangInterpreter(head: Uint8Array): string | null {
  const darwin = process.platform === 'darwin'
  const line = head.subarray(0, darwin ? 512 : LINUX_SHEBANG_BYTES)
  const nl = line.indexOf(0x0a, 2)
  const comment = darwin ? line.indexOf(0x23, 2) : -1
  if (darwin && nl === -1 && comment === -1) {
    return null
  }
  const nul = line.indexOf(0x00, 2)
  const end = Math.min(
    nl === -1 ? line.length : nl,
    comment === -1 ? line.length : comment,
    nul === -1 ? line.length : nul
  )
  let start = 2
  while (start < end && (head[start] === 0x20 || head[start] === 0x09)) {
    start += 1
  }
  let tokenEnd = start
  while (tokenEnd < end && head[tokenEnd] !== 0x20 && head[tokenEnd] !== 0x09) {
    tokenEnd += 1
  }
  if (tokenEnd === start || (!darwin && tokenEnd === LINUX_SHEBANG_BYTES)) {
    return null
  }
  return decodeAbsoluteUtf8Path(head.subarray(start, tokenEnd))
}

function* parseElfInterpreter(
  head: Uint8Array
): Generator<FileSliceRequest, string | null, Uint8Array> {
  const is64 = head[4] === 2
  const le = head[5] === 1
  if ((!is64 && head[4] !== 1) || (!le && head[5] !== 2) || (is64 && head.length < 64)) {
    return null
  }
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const phoff = is64 ? readSafeUint64(view, 32, le) : view.getUint32(28, le)
  const phentsize = view.getUint16(is64 ? 54 : 42, le)
  const phnum = view.getUint16(is64 ? 56 : 44, le)
  const phBytes = phnum * phentsize
  if (
    !phoff ||
    !phnum ||
    phentsize < (is64 ? 56 : 32) ||
    phBytes > MAX_ELF_PHDR_TABLE_BYTES ||
    !Number.isSafeInteger(phoff + phBytes)
  ) {
    return null
  }
  const phdrs =
    phoff + phBytes <= head.length
      ? head.subarray(phoff, phoff + phBytes)
      : yield { offset: phoff, length: phBytes }
  if (phdrs.length < phBytes) {
    return null
  }
  const phView = new DataView(phdrs.buffer, phdrs.byteOffset, phdrs.byteLength)
  for (let i = 0; i < phnum; i += 1) {
    const off = i * phentsize
    if (phView.getUint32(off, le) !== ELF_PT_INTERP) {
      continue
    }
    const interpOff = is64 ? readSafeUint64(phView, off + 8, le) : phView.getUint32(off + 4, le)
    const interpSize = is64 ? readSafeUint64(phView, off + 32, le) : phView.getUint32(off + 16, le)
    if (
      interpOff === null ||
      !interpSize ||
      interpSize > MAX_ELF_INTERP_BYTES ||
      !Number.isSafeInteger(interpOff + interpSize)
    ) {
      return null
    }
    const raw =
      interpOff + interpSize <= head.length
        ? head.subarray(interpOff, interpOff + interpSize)
        : yield { offset: interpOff, length: interpSize }
    const nul = raw.length < interpSize ? -1 : raw.indexOf(0)
    if (nul <= 0) {
      return null
    }
    return decodeAbsoluteUtf8Path(raw.subarray(0, nul))
  }
  return null
}

function* parseExecutableInterpreter(): Generator<FileSliceRequest, string | null, Uint8Array> {
  const head = yield { offset: 0, length: INTERPRETER_HEAD_BYTES }
  if (head.length >= 2 && head[0] === 0x23 && head[1] === 0x21) {
    return parseShebangInterpreter(head)
  }
  if (
    head.length >= 52 &&
    head[0] === 0x7f &&
    head[1] === 0x45 &&
    head[2] === 0x4c &&
    head[3] === 0x46
  ) {
    return yield* parseElfInterpreter(head)
  }
  return null
}

function runFileReaderSync<T>(
  filePath: string,
  run: (readAt: (offset: number, length: number) => Uint8Array) => T,
  fallback: T
): T {
  let fd: number | null = null
  try {
    const openFd = openSync(filePath, 'r')
    fd = openFd
    return run((offset, length) => {
      const buf = Buffer.alloc(length)
      return buf.subarray(0, readSync(openFd, buf, 0, length, offset))
    })
  } catch {
    return fallback
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // Advisory cleanup must not override the lookup result.
      }
    }
  }
}

/** Returns the absolute `#!` interpreter or ELF `PT_INTERP` loader named by a file, or null. */
export function readExecutableInterpreterSync(filePath: string): string | null {
  return runFileReaderSync(
    filePath,
    (readAt) => {
      const parser = parseExecutableInterpreter()
      let step = parser.next()
      while (!step.done) {
        step = parser.next(readAt(step.value.offset, step.value.length))
      }
      return step.value
    },
    null
  )
}

export async function readExecutableInterpreterAsync(
  filePath: string,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(filePath, 'r')
    const parser = parseExecutableInterpreter()
    let step = parser.next()
    while (!step.done) {
      signal?.throwIfAborted()
      const { offset, length } = step.value
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, offset)
      step = parser.next(buffer.subarray(0, bytesRead))
    }
    return step.value
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

export async function readFileHead(filePath: string, maxBytes: number): Promise<Uint8Array> {
  const handle = await open(filePath, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(maxBytes), 0, maxBytes, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close().catch(() => {})
  }
}

/** Compiled binaries need no Node PATH pairing, which would only reorder Homebrew/system entries. */
export function isNativeExecutable(commandPath: string): boolean {
  return runFileReaderSync(
    commandPath,
    (readAt) => hasNativeExecutableMagic(readAt(0, NATIVE_EXECUTABLE_HEAD_BYTES)),
    false
  )
}

// Windows reads the first case-insensitive PATH match; mirror windows-path-segment-merge without importing main so dedupe cannot discard an unread alias.
export function firstWindowsPathEnvKey(env: NodeJS.ProcessEnv): string {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === 'path' && env[key] !== undefined) {
      return key
    }
  }
  return 'Path'
}
