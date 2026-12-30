import { getRuntimePathBasename } from '../../file-access/cross-platform-path'
import {
  isShellProcess,
  MSYS_PROMPT_TITLE_RE,
  titleShowsNoAgent
} from '../process/shell-process-detection'

const DEFAULT_TERMINAL_TITLE_RE = /^terminal(?: \d+)?$/i
const LEADING_SHELL_SPINNER_RE =
  /^(?:[\u2733\u2726\u23F2\u25C7\u270B\u25B2\u2800-\u28FF\u25D0-\u25D3]+\s*|\*\s+)/

function isHomeRelativeDirectoryTitle(trimmed: string): boolean {
  return /(?:^|[\s:])~\//.test(trimmed) && !MSYS_PROMPT_TITLE_RE.test(trimmed)
}

function isLoginShellTitle(trimmed: string): boolean {
  return trimmed.length > 1 && trimmed.startsWith('-') && isShellProcess(trimmed.slice(1))
}

export function isBareShellTitle(value: string): boolean {
  const trimmed = value.trim()
  return (
    trimmed.length > 0 &&
    !isHomeRelativeDirectoryTitle(trimmed) &&
    (isShellProcess(trimmed) || isLoginShellTitle(trimmed))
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
    DEFAULT_TERMINAL_TITLE_RE.test(trimmed) ||
    titleShowsNoAgent(trimmed, defaultTitle) ||
    isLoginShellTitle(trimmed)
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
  if (isHomeRelativeDirectoryTitle(strippedOscTitle)) {
    return strippedOscTitle === defaultTitle ? null : strippedOscTitle
  }
  if (!strippedOscTitle || isNonMeaningfulTerminalTitle(strippedOscTitle, defaultTitle)) {
    return null
  }
  return strippedOscTitle
}
