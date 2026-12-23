export const DEFAULT_ENTER_RTT_MS = 30
export const DEFAULT_EXIT_RTT_MS = 20
export const DEFAULT_SINGLE_KEY_GLITCH_MS = 50
export const EXIT_CONSECUTIVE_LOW_SAMPLES = 4
export const MAX_PENDING_OPS = 64
export const MAX_VERTICAL_SHIFT = 4
export const MAX_MIDLINE_SHIFT_COLS = 128

// prettier-ignore
export const DEFAULT_EXCLUDED_PROGRAMS: readonly string[] = [
  'vim', 'nvim', 'vi', 'nano', 'emacs', 'less', 'more', 'man',
  'tmux', 'screen', 'htop', 'top', 'btop', 'sudo', 'su', 'passwd',
  'ssh', 'sftp', 'gpg', 'pinentry', 'fzf', 'lazygit', 'tig', 'mc', 'ranger'
]

export type ClassifiedPredictiveInput =
  | { readonly kind: 'printable'; readonly char: string }
  | { readonly kind: 'backspace' | 'cursor-left' | 'cursor-right' | 'boundary' }

export function normalizeProgramName(name: string | null | undefined): string {
  const trimmed = name?.trim()
  if (!trimmed) {
    return ''
  }
  const slash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed
  const lower = (base.startsWith('-') ? base.slice(1) : base).toLowerCase()
  return lower.endsWith('.exe') || lower.endsWith('.com') ? lower.slice(0, -4) : lower
}

export function buildExcludedProgramSet(programs: readonly string[]): ReadonlySet<string> {
  const result = new Set<string>()
  for (const program of programs) {
    const normalized = normalizeProgramName(program)
    if (normalized) {
      result.add(normalized)
    }
  }
  return result
}

export function isExcludedPredictiveEchoProgram(
  processName: string | null | undefined,
  excluded: ReadonlySet<string>
): boolean {
  const normalized = normalizeProgramName(processName)
  return normalized.length > 0 && excluded.has(normalized)
}

export function classifyPredictiveInput(data: string): ClassifiedPredictiveInput {
  if (data.length === 1) {
    const code = data.charCodeAt(0)
    if (code >= 0x20 && code <= 0x7e) {
      return { kind: 'printable', char: data }
    }
    return code === 0x7f || code === 0x08 ? { kind: 'backspace' } : { kind: 'boundary' }
  }
  if (data === '\x1b[D' || data === '\x1bOD') {
    return { kind: 'cursor-left' }
  }
  if (data === '\x1b[C' || data === '\x1bOC') {
    return { kind: 'cursor-right' }
  }
  return { kind: 'boundary' }
}

/** Box-drawing and block-element glyphs mark TUI frames that predictions must not overwrite. */
export function isBoxDrawingOrBorderChar(ch: string): boolean {
  if (ch.length !== 1) {
    return false
  }
  const code = ch.charCodeAt(0)
  return code >= 0x2500 && code <= 0x259f
}

export function computePredictionExpiryMs(srttMs: number | null): number {
  return Math.max(500, Math.min(3_000, Math.round((srttMs ?? 120) * 2.5 + 150)))
}

export function computeAckGraceMs(srttMs: number | null): number {
  return Math.max(120, Math.min(350, Math.round((srttMs ?? 80) * 0.5 + 120)))
}
