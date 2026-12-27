export type ExternalTerminalMode = 'builtin' | 'external'

export type ExternalTerminalSettings = {
  /** Whether user-initiated New Terminal opens in Orca or an external terminal app. */
  externalTerminalMode?: ExternalTerminalMode
  /** Command template with optional `{cwd}` placeholder for launching an external terminal app. */
  externalTerminalCommand?: string
}

export type ExternalTerminalPreset = {
  id: string
  label: string
  command: string
}

export const EXTERNAL_TERMINAL_CWD_PLACEHOLDER = '{cwd}'

const MAC_EXTERNAL_TERMINAL_PRESETS: readonly ExternalTerminalPreset[] = [
  { id: 'ghostty', label: 'Ghostty', command: 'open -a Ghostty {cwd}' },
  { id: 'iterm', label: 'iTerm2', command: 'open -a iTerm {cwd}' },
  { id: 'terminal', label: 'Terminal', command: 'open -a Terminal {cwd}' },
  { id: 'wezterm', label: 'WezTerm', command: 'wezterm start --cwd {cwd}' },
  { id: 'alacritty', label: 'Alacritty', command: 'alacritty --working-directory {cwd}' },
  { id: 'kitty', label: 'Kitty', command: 'kitty --directory {cwd}' }
]

const LINUX_EXTERNAL_TERMINAL_PRESETS: readonly ExternalTerminalPreset[] = [
  { id: 'ghostty', label: 'Ghostty', command: 'ghostty --working-directory={cwd}' },
  { id: 'wezterm', label: 'WezTerm', command: 'wezterm start --cwd {cwd}' },
  { id: 'alacritty', label: 'Alacritty', command: 'alacritty --working-directory {cwd}' },
  { id: 'kitty', label: 'Kitty', command: 'kitty --directory {cwd}' },
  {
    id: 'gnome-terminal',
    label: 'GNOME Terminal',
    command: 'gnome-terminal --working-directory={cwd}'
  },
  { id: 'konsole', label: 'Konsole', command: 'konsole --workdir {cwd}' }
]

const WINDOWS_EXTERNAL_TERMINAL_PRESETS: readonly ExternalTerminalPreset[] = [
  { id: 'windows-terminal', label: 'Windows Terminal', command: 'wt -d {cwd}' },
  { id: 'wezterm', label: 'WezTerm', command: 'wezterm start --cwd {cwd}' },
  { id: 'alacritty', label: 'Alacritty', command: 'alacritty --working-directory {cwd}' }
]

export function getExternalTerminalPresets(
  platform: 'darwin' | 'linux' | 'win32'
): readonly ExternalTerminalPreset[] {
  if (platform === 'darwin') {
    return MAC_EXTERNAL_TERMINAL_PRESETS
  }
  if (platform === 'win32') {
    return WINDOWS_EXTERNAL_TERMINAL_PRESETS
  }
  return LINUX_EXTERNAL_TERMINAL_PRESETS
}

export function normalizeExternalTerminalMode(value: unknown): ExternalTerminalMode {
  return value === 'external' ? 'external' : 'builtin'
}

export function normalizeExternalTerminalCommand(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}
