import {
  findOscTerminatorStart,
  type TerminalOscColorQueryReplyColors
} from './terminal-osc-color-reply'
import {
  MAX_APPEARANCE_OSC_BODY_CHARS,
  parseTerminalOscAppearanceQuery
} from './terminal-osc-appearance-query'
import {
  parseXColorSpec,
  TERMINAL_VIEW_ANSI_COLOR_COUNT,
  terminalViewRgbToCssHex,
  type TerminalViewRgb
} from './terminal-view-attributes'

// Why a bound: a torn OSC is held across reads, and a runaway one must not grow forever.
const MAX_PENDING_OSC_CHARS = 256
// Shell command markers can carry the command line (fish's cmdline_url); match the OSC 133 scanner's carry.
const MAX_PENDING_OSC_133_CHARS = 4096
// oxlint-disable-next-line no-control-regex -- BEL, CAN, SUB, ESC or ST ends an OSC.
const OSC_END = /[\x07\x18\x1a\x1b\x9c]/

function isTitle(input: string): boolean {
  return input.startsWith('\x1b]0;') || input.startsWith('\x1b]2;')
}

type ColorSlot = 'foreground' | 'background' | 'cursor'

// OSC 10/11/12 stack extra params onto consecutive slots, as xterm does: `OSC 10;fg;bg;cursor`.
const SET_SLOTS: Record<string, readonly ColorSlot[]> = {
  '10': ['foreground', 'background', 'cursor'],
  '11': ['background', 'cursor'],
  '12': ['cursor']
}
const RESET_SLOTS: Record<string, ColorSlot> = {
  '110': 'foreground',
  '111': 'background',
  '112': 'cursor'
}

/** Cheap prefilter so non-colour OSCs (titles, hyperlinks) are never sliced: 10/11 and 110/111, plus 4/104 and
 *  12/112 when the owner answers palette and cursor queries. */
function mayBeColorOsc(input: string, bodyStart: number, appearance: boolean): boolean {
  const next = input[bodyStart + 1]
  if (input[bodyStart] === '4') {
    return appearance && next === ';'
  }
  return input[bodyStart] === '1' && (next === '0' || next === '1' || (appearance && next === '2'))
}

/** Receives each OSC 133 payload; `adjacent` means no other output since the previous one. */
export type TerminalOsc133MarkerSink = { noteMarker: (payload: string, adjacent: boolean) => void }

// Why char codes: this runs for every OSC in every PTY read.
function isOsc133(input: string, bodyStart: number): boolean {
  return (
    input.charCodeAt(bodyStart) === 0x31 &&
    input.charCodeAt(bodyStart + 1) === 0x33 &&
    input.charCodeAt(bodyStart + 2) === 0x33 &&
    input.charCodeAt(bodyStart + 3) === 0x3b
  )
}

/** Mirror app-set OSC 10/11 and their resets for the PTY owner, and OSC 4/12 for an owner that answers them; theme
 *  changes drop overrides like the viewer does. */
export class TerminalOscColorOverrideTracker {
  private pending = ''
  private oversizedTitleOpen = false
  private overrides: TerminalOscColorQueryReplyColors = {}
  private cursor: TerminalViewRgb | null = null
  private readonly palette = new Map<number, TerminalViewRgb>()
  private overridesBase: string | null = null
  private readonly maxPendingChars: number
  private markerEndsInput = false

  /** `appearance`: also track palette and cursor, holding a torn SET of every palette slot. `commandMarkers` sees each
   *  OSC 133 payload in this same pass; `adjacent` means no other output since the previous one. */
  constructor(
    private readonly appearance = false,
    private readonly commandMarkers?: TerminalOsc133MarkerSink
  ) {
    this.maxPendingChars = appearance ? MAX_APPEARANCE_OSC_BODY_CHARS + 16 : MAX_PENDING_OSC_CHARS
  }

  /** An echoed BEL must not commit an unfinished color SET, link or shell marker. */
  get canFinishTitleOrColorQuery(): boolean {
    if (this.oversizedTitleOpen) {
      return true
    }
    if (!this.pending.startsWith('\x1b]') || OSC_END.test(this.pending.slice(2))) {
      return false
    }
    if (isTitle(this.pending)) {
      return true
    }
    const query = parseTerminalOscAppearanceQuery(`${this.pending}\x07`, 0)
    return query.kind === 'appearance' && query.entries.every((entry) => entry.spec === '?')
  }

  /** `currentBase` is read only when an app sets a colour. */
  scan(data: string, currentBase: () => TerminalOscColorQueryReplyColors): void {
    if (this.oversizedTitleOpen && OSC_END.test(data)) {
      this.oversizedTitleOpen = false
    }
    const input = this.pending + data
    this.pending = ''
    let offset = input.indexOf('\x1b]')
    let markerEnd = this.markerEndsInput ? 0 : -1
    while (offset !== -1) {
      const bodyStart = offset + 2
      const terminator = findOscTerminatorStart(input, bodyStart)
      const isBel = input[terminator] === '\x07'
      if (terminator === -1 || (!isBel && terminator === input.length - 1)) {
        const tail = input.slice(offset)
        const maxChars =
          this.commandMarkers && isOsc133(tail, 2)
            ? MAX_PENDING_OSC_133_CHARS
            : this.maxPendingChars
        this.pending = tail.length <= maxChars ? tail : ''
        this.oversizedTitleOpen = !this.pending && isTitle(tail) && !OSC_END.test(tail.slice(2))
        this.markerEndsInput = markerEnd === offset && this.pending !== ''
        return
      }
      const terminated = isBel || input[terminator + 1] === '\\'
      if (terminated && mayBeColorOsc(input, bodyStart, this.appearance)) {
        this.apply(input.slice(bodyStart, terminator), currentBase)
      } else if (terminated && this.commandMarkers && isOsc133(input, bodyStart)) {
        this.commandMarkers.noteMarker(input.slice(bodyStart + 4, terminator), markerEnd === offset)
        markerEnd = isBel ? terminator + 1 : terminator + 2
      }
      offset = input.indexOf('\x1b]', isBel ? terminator + 1 : terminator)
    }
    if (input.endsWith('\x1b')) {
      this.pending = '\x1b'
    }
    this.markerEndsInput = markerEnd === input.length - this.pending.length
  }

  resolve(base: TerminalOscColorQueryReplyColors): TerminalOscColorQueryReplyColors {
    if (this.overridesBase !== null && this.overridesBase !== baseKey(base)) {
      this.overrides = {}
      this.cursor = null
      this.palette.clear()
      this.overridesBase = null
    }
    const foreground = this.overrides.foreground ?? base.foreground
    const background = this.overrides.background ?? base.background
    const resolved: TerminalOscColorQueryReplyColors = {}
    if (foreground !== undefined) {
      resolved.foreground = foreground
    }
    if (background !== undefined) {
      resolved.background = background
    }
    return resolved
  }

  /** App-set cursor and palette colours, valid only after `resolve` has seen the current base. */
  resolvedCursor(): TerminalViewRgb | null {
    return this.cursor
  }

  resolvedPaletteColor(index: number): TerminalViewRgb | undefined {
    return this.palette.get(index)
  }

  private apply(body: string, currentBase: () => TerminalOscColorQueryReplyColors): void {
    const [ident = '', ...params] = body.split(';')
    if (ident === '4' || ident === '104') {
      if (this.appearance) {
        this.applyPalette(ident, params, currentBase)
      }
      return
    }
    const reset = RESET_SLOTS[ident]
    if ((reset === 'cursor' || ident === '12') && !this.appearance) {
      return
    }
    if (reset === 'cursor') {
      this.cursor = null
      return
    }
    if (reset) {
      const next: TerminalOscColorQueryReplyColors = {}
      if (reset !== 'foreground' && this.overrides.foreground) {
        next.foreground = this.overrides.foreground
      }
      if (reset !== 'background' && this.overrides.background) {
        next.background = this.overrides.background
      }
      this.overrides = next
      return
    }
    for (const [index, slot] of (SET_SLOTS[ident] ?? []).entries()) {
      const rgb = params[index] === undefined ? null : parseXColorSpec(params[index])
      if (rgb && (slot !== 'cursor' || this.appearance)) {
        this.rebase(currentBase)
        if (slot === 'cursor') {
          this.cursor = rgb
        } else {
          const hex = terminalViewRgbToCssHex(rgb)
          const next: TerminalOscColorQueryReplyColors = {}
          const fg = slot === 'foreground' ? hex : this.overrides.foreground
          const bg = slot === 'background' ? hex : this.overrides.background
          if (fg !== undefined) {
            next.foreground = fg
          }
          if (bg !== undefined) {
            next.background = bg
          }
          this.overrides = next
        }
      }
    }
  }

  private applyPalette(
    ident: string,
    params: string[],
    currentBase: () => TerminalOscColorQueryReplyColors
  ): void {
    if (ident === '104') {
      if (params.length === 0 || (params.length === 1 && params[0] === '')) {
        this.palette.clear()
        return
      }
      for (const param of params) {
        const index = parsePaletteIndex(param)
        if (index !== -1) {
          this.palette.delete(index)
        }
      }
      return
    }
    for (let i = 0; i + 1 < params.length; i += 2) {
      const index = parsePaletteIndex(params[i])
      const rgb = parseXColorSpec(params[i + 1])
      if (index !== -1 && rgb) {
        this.rebase(currentBase)
        this.palette.set(index, rgb)
      }
    }
  }

  /** Drop overrides made against an older theme before recording one against the current theme. */
  private rebase(currentBase: () => TerminalOscColorQueryReplyColors): void {
    const base = currentBase()
    this.resolve(base)
    this.overridesBase = baseKey(base)
  }
}

function parsePaletteIndex(param: string): number {
  if (!/^\d+$/.test(param)) {
    return -1
  }
  const index = Number(param)
  return index < TERMINAL_VIEW_ANSI_COLOR_COUNT ? index : -1
}

function baseKey(colors: TerminalOscColorQueryReplyColors): string {
  return `${colors.foreground ?? ''}\n${colors.background ?? ''}`
}
