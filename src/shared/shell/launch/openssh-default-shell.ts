import { isUtf8 } from 'node:buffer'
import { runProcessSync } from '@orca/process-host'
import type { ProcessResult } from '@orca/process-host/process-spec'
import { windowsSystem32Binary } from '@orca/process-host/windows-system-binary'
import { textDecoderForOemCodePage } from './windows-oem-code-page'

const OPENSSH_REGISTRY_KEY = 'HKLM\\SOFTWARE\\OpenSSH'
const OEM_CODE_PAGE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage'
const FAILED_PROBE_COOLDOWN_MS = 30_000
const DEFAULT_SHELL_QUERY_TIMEOUT_MS = 3_000
const OEM_CODE_PAGE_QUERY_TIMEOUT_MS = 1_000
let openSshDefaultShell: string | undefined
let retryProbeAt = -Infinity
let cachedOemCodePage: string | undefined

export type ReadOpenSshDefaultShellOptions = {
  /** UTF-16 native registry read: returns the shell path, '' when unset, or undefined to fall back to reg.exe. */
  readNativeDefaultShell?: () => string | undefined
}

function queryRegSync(
  args: readonly string[],
  timeoutMs: number,
  captureStdoutAsBytes = false
): ProcessResult {
  return runProcessSync({
    program: windowsSystem32Binary('reg.exe'),
    args,
    timeoutMs,
    captureStdoutAsBytes
  })
}

function readOemCodePageSync(): string | null {
  if (cachedOemCodePage !== undefined) {
    return cachedOemCodePage
  }
  const result = queryRegSync(
    ['query', OEM_CODE_PAGE_KEY, '/v', 'OEMCP'],
    OEM_CODE_PAGE_QUERY_TIMEOUT_MS
  )
  const page =
    result.code === 0 && !result.timedOut
      ? (/^\s*OEMCP\s+REG_SZ\s+(\d+)\s*$/im.exec(result.stdout)?.[1] ?? null)
      : null
  if (!page) {
    return null
  }
  cachedOemCodePage = page
  return page
}

/**
 * reg.exe writes in its console's output code page (the OEM page normally, UTF-8 under `chcp 65001`).
 * Valid UTF-8 decodes directly without spawning a second reg.exe; non-UTF-8 OEM bytes decode via OEMCP.
 * Returns null if OEMCP cannot be read so the caller retries after cooldown instead of caching mojibake.
 */
function decodeRegQueryOutputSync(bytes: Buffer): string | null {
  if (process.platform !== 'win32' || isUtf8(bytes)) {
    return bytes.toString('utf8')
  }
  const page = readOemCodePageSync()
  if (!page) {
    return null
  }
  const decoder = textDecoderForOemCodePage(page)
  return decoder ? decoder.decode(bytes) : bytes.toString('utf8')
}

/** The Windows OpenSSH server's `DefaultShell` login shell, or '' when unset or unreadable. Memoized; failed probes retry after a cooldown. */
export function readOpenSshDefaultShell(options?: ReadOpenSshDefaultShellOptions): string {
  if (openSshDefaultShell !== undefined) {
    return openSshDefaultShell
  }
  if (performance.now() < retryProbeAt) {
    return ''
  }

  try {
    const nativeValue = options?.readNativeDefaultShell?.()
    if (nativeValue !== undefined) {
      openSshDefaultShell = nativeValue
      return openSshDefaultShell
    }
  } catch {
    // Missing or unusable native registry addon: fall back to reg.exe below.
  }

  try {
    const result = queryRegSync(
      ['query', OPENSSH_REGISTRY_KEY, '/v', 'DefaultShell'],
      DEFAULT_SHELL_QUERY_TIMEOUT_MS,
      true
    )
    // reg.exe exits 1 when the value is unset, which is a real answer.
    if (!result.timedOut && result.code === 1) {
      openSshDefaultShell = ''
      return openSshDefaultShell
    }
    if (!result.timedOut && result.code === 0) {
      const stdout = decodeRegQueryOutputSync(result.stdoutBytes ?? Buffer.alloc(0))
      if (stdout !== null) {
        openSshDefaultShell = stdout.match(/^\s*DefaultShell\s+REG_\w+\s+(.+?)\s*$/im)?.[1] ?? ''
        return openSshDefaultShell
      }
    }
  } catch {
    // Unreadable: retry after the cooldown.
  }

  // The probe blocks for up to 3s, so a failing one must not run on every launch.
  retryProbeAt = performance.now() + FAILED_PROBE_COOLDOWN_MS
  return ''
}

export function resetOpenSshDefaultShellCacheForTests(): void {
  openSshDefaultShell = undefined
  retryProbeAt = -Infinity
  cachedOemCodePage = undefined
}
