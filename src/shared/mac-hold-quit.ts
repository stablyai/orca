import { keybindingMatchesInput } from './keybindings/matching'

export const HOLD_QUIT_DURATION_MS = 1000

export const HOLD_QUIT_MODES = ['off', 'while-working', 'always'] as const

export type HoldQuitMode = (typeof HOLD_QUIT_MODES)[number]

export type HoldQuitSettings = { holdQuitWhileAgentsWork?: HoldQuitMode }

export function isHoldQuitMode(value: unknown): value is HoldQuitMode {
  return value === 'off' || value === 'while-working' || value === 'always'
}

export function normalizeHoldQuitMode(value: unknown): HoldQuitMode {
  if (value === 'always') {
    return 'always'
  }
  if (value === 'while-working' || value === true) {
    return 'while-working'
  }
  return 'off'
}

export function isHoldQuitEnabled(value: unknown): boolean {
  return normalizeHoldQuitMode(value) !== 'off'
}

export type HoldQuitNotice = {
  phase: 'starting' | 'holding' | 'released' | 'unavailable' | 'dismissed'
  agentsWorking?: boolean
}

export type HoldQuitInput = {
  type: string
  key?: string
  code?: string
  meta?: boolean
  control?: boolean
  alt?: boolean
  shift?: boolean
  isAutoRepeat?: boolean
}

export function isHoldQuitChord(input: HoldQuitInput): boolean {
  return keybindingMatchesInput('Cmd+Q', input, 'darwin')
}
