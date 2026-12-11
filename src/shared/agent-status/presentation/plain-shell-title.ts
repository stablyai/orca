import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import { isShellProcess, titleShowsNoAgent } from '../process/shell-process-detection'

const DEFAULT_TERMINAL_TITLE_RE = /^terminal(?: \d+)?$/i
const LEADING_SHELL_SPINNER_RE =
  /^(?:[\u2733\u2726\u23F2\u25C7\u270B\u25B2\u2800-\u28FF\u25D0-\u25D3]+\s*|\*\s+)/

export function isBareShellTitle(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) {
    return false
  }
  const withoutLoginDash = trimmed.startsWith('-') ? trimmed.slice(1) : trimmed
  return (
    isShellProcess(trimmed) || (withoutLoginDash.length > 0 && isShellProcess(withoutLoginDash))
  )
}

export function isNonMeaningfulTerminalTitle(
  value: string,
  defaultTitle: string | undefined
): boolean {
  const trimmed = value.trim()
  if (!trimmed) {
    return true
  }
  return (
    isBareShellTitle(trimmed) ||
    titleShowsNoAgent(trimmed, defaultTitle) ||
    DEFAULT_TERMINAL_TITLE_RE.test(trimmed)
  )
}

export function stripLeadingShellSpinner(oscTitle: string): string {
  return oscTitle.trim().replace(LEADING_SHELL_SPINNER_RE, '').trim()
}

export function extractFolderTitle(folderPath: string | null | undefined): string {
  const trimmed = folderPath?.trim()
  return trimmed ? getRuntimePathBasename(trimmed) : ''
}

export function resolveMeaningfulShellOscTitle(
  strippedOscTitle: string,
  defaultTitle: string | undefined
): string | null {
  if (!strippedOscTitle || isNonMeaningfulTerminalTitle(strippedOscTitle, defaultTitle)) {
    return null
  }
  return strippedOscTitle
}
