const VSCODE_LAUNCHER_NAMES = new Set(['code', 'code-insiders', 'code - insiders'])
const CURSOR_LAUNCHER_NAMES = new Set(['cursor', 'grok-build'])
const WINC_LAUNCHER_NAMES = new Set(['winc'])
const WINDOWS_ABSOLUTE_PATH = /^(?:[a-z]:[\\/]|\\\\)/i
const CURSOR_MAC_BUNDLE_CODE_CLI =
  /\/(?:Cursor|Grok Build)\.app\/Contents\/Resources\/app\/bin\/code$/i
const ZED_MAC_BUNDLE_CLI = /\/Zed[^/]*\.app\/Contents\/MacOS\/cli$/

/** `vscode-remote` editors take `--remote ssh-remote+<authority>`; Zed and Winc take `ssh://` URLs. */
export type RemoteSshEditorKind = 'vscode-remote' | 'zed' | 'winc'

function stripMatchingQuotes(value: string): string {
  const trimmed = value.trim()
  const quote = trimmed[0]
  if ((quote === '"' || quote === "'") && trimmed.endsWith(quote)) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

function getLauncherName(command: string): string {
  const segments = stripMatchingQuotes(command).split(/[\\/]/)
  const fileName = segments.at(-1) ?? ''
  return fileName.replace(/\.(?:cmd|exe|bat)$/i, '').toLowerCase()
}

export function isVsCodeLauncherExecutable(command: string): boolean {
  return VSCODE_LAUNCHER_NAMES.has(getLauncherName(command))
}

export function isCursorLauncherExecutable(command: string): boolean {
  return (
    CURSOR_LAUNCHER_NAMES.has(getLauncherName(command)) ||
    CURSOR_MAC_BUNDLE_CODE_CLI.test(stripMatchingQuotes(command))
  )
}

export function getRemoteSshEditorKind(executable: string): RemoteSshEditorKind | null {
  const name = getLauncherName(executable)
  if (VSCODE_LAUNCHER_NAMES.has(name) || CURSOR_LAUNCHER_NAMES.has(name)) {
    return 'vscode-remote'
  }
  if (WINC_LAUNCHER_NAMES.has(name)) {
    return 'winc'
  }
  // Arch and Fedora package the Zed CLI as zeditor; macOS bundles it as Zed*.app/Contents/MacOS/cli.
  return name === 'zed' ||
    name === 'zeditor' ||
    ZED_MAC_BUNDLE_CLI.test(stripMatchingQuotes(executable))
    ? 'zed'
    : null
}

export function isRemoteSshEditorCommand(command: string | undefined): boolean {
  const trimmed = command?.trim() || 'code'
  const unquoted = stripMatchingQuotes(trimmed)
  if (!/\s/.test(unquoted)) {
    return getRemoteSshEditorKind(unquoted) !== null
  }

  const isAbsolutePath = unquoted.startsWith('/') || WINDOWS_ABSOLUTE_PATH.test(unquoted)
  return isAbsolutePath && getRemoteSshEditorKind(unquoted) !== null
}
