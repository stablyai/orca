import { closeSync, openSync, readSync } from 'node:fs'
import { open } from 'node:fs/promises'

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
  let fd: number | null = null
  try {
    fd = openSync(commandPath, 'r')
    const head = Buffer.alloc(NATIVE_EXECUTABLE_HEAD_BYTES)
    return hasNativeExecutableMagic(head.subarray(0, readSync(fd, head, 0, head.length, 0)))
  } catch {
    return false
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // Advisory cleanup must not override the runtime pairing decision.
      }
    }
  }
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
