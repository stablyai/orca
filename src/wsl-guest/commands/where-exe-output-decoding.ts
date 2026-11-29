import { runProcess } from '@orca/process-host'
import { getRegExePath } from '../../main/windows/windows-command-paths'
import { createWindowsOemDecoder } from '../../main/windows/windows-shell-output-decoding'

const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true })
let windowsOemCodePage: Promise<string | undefined> | undefined

// The relay bundle has no registry addon; reg.exe prints OEMCP's digits in ASCII.
function readWindowsOemCodePage(): Promise<string | undefined> {
  windowsOemCodePage ??= runProcess({
    program: getRegExePath(),
    args: ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'OEMCP'],
    timeoutMs: 5000
  }).then(
    (result) => /OEMCP\s+REG_SZ\s+(\d+)/.exec(result.stdout)?.[1],
    () => undefined
  )
  return windowsOemCodePage
}

// A hidden where.exe console prints in the OEM code page, never mixed with UTF-8, so decode it whole.
export async function decodeWhereExeOutput(
  bytes: Buffer,
  readCodePage: () => Promise<string | undefined> = readWindowsOemCodePage
): Promise<string> {
  try {
    return strictUtf8Decoder.decode(bytes)
  } catch {
    return createWindowsOemDecoder(await readCodePage())?.decode(bytes) ?? bytes.toString('utf8')
  }
}
