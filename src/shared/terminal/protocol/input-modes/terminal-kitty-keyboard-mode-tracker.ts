import { ownRetainedString } from '../../../text/own-retained-string'
import { parseCsiDecimalSlice, terminalModeScanTail } from '../escape/terminal-mode-scan-tail'
import { parseTerminalKittyKeyboardFlags } from './terminal-kitty-keyboard-flags'

// Carry split PTY/SSH escapes while bounding malformed streams.
const KITTY_SCAN_TAIL_LIMIT = 4096

// Match xterm’s InputHandler stack cap so the mirror cannot outgrow the renderer.
const KITTY_STACK_LIMIT = 16

// Hoisted: scanInternal is synchronous and never re-enters; skip high-frequency sync/cursor/paste modes in native regex.
const KITTY_MODE_RE =
  // oxlint-disable-next-line no-control-regex -- terminal escape sequences require control chars
  /\x1bc|(?:\x1b\[|\x9b)(?:!p|\?(?!2026[hl]|25[hl]|2004[hl])([0-9;]+)([hl])|([<>=])([0-9;]*)u|>4(?:;([0-9]*))?m)/g

/** A pushed flags slot plus whether the value it will restore was ever proven. */
type KittyStackFrame = { flags: number; known: boolean }

/** Mirror xterm’s exact per-screen flags/stacks, 47/1047/1049 swaps, RIS and DECSTR; the public API exposes no Kitty flags.
 * Renderer writes reassert the mirror after skipped/discarded bytes; daemon snapshots need it because SerializeAddon omits Kitty state. */
export class TerminalKittyKeyboardModeTracker {
  private scanTail = ''
  private currentFlags = 0
  private mainFlags = 0
  private altFlags = 0
  private currentKnown = true
  private mainKnown = true
  private altKnown = true
  private mainStack: KittyStackFrame[] = []
  private altStack: KittyStackFrame[] = []
  /** False once a snapshot replaced state whose push history was never observed. */
  private mainStackComplete = true
  private altStackComplete = true
  private alternateScreenActive = false
  private scannedCharacters = 0
  private lastAlternateScreenSwitchOffset = -1
  // Constructor zero proves nothing for an existing PTY; ground only on fresh-PTY reset, proven snapshot or absolute mode output.
  private baselineProven = false
  // modifyOtherKeys gates the same keys when apps such as pi fall back after an unanswered Kitty query.
  private modifyOtherKeysState = 0
  private readonly kittyKeyboard: boolean

  /** `kittyKeyboard: false` mirrors an xterm with the protocol withheld, which ignores `CSI u`. */
  constructor(options: { kittyKeyboard?: boolean } = {}) {
    this.kittyKeyboard = options.kittyKeyboard ?? true
  }

  /** Effective input flags; 0 is also the unknown-state fallback. Use snapshotFlags when proof matters. */
  get flags(): number {
    return this.currentFlags
  }

  /** Publish only proven active-screen flags; snapshots/transitions with missing history must not become known zero. */
  get snapshotFlags(): number | undefined {
    return this.currentKnown ? this.currentFlags : undefined
  }

  /** Evidence grounds the baseline for this PTY; consumers must not carry constructor defaults through unproven snapshots. */
  get hasProvenBaseline(): boolean {
    return this.baselineProven
  }

  /** Last XTMODKEYS level the app set for modifyOtherKeys; 0 when off or never set. */
  get modifyOtherKeys(): number {
    return this.modifyOtherKeysState
  }

  get isAlternateScreen(): boolean {
    return this.alternateScreenActive
  }

  get hasObservedAlternateScreenSwitch(): boolean {
    return this.lastAlternateScreenSwitchOffset !== -1
  }

  /** Checkpoint at the end of the scanned input, including any incomplete escape. */
  get scanPosition(): number {
    return this.scannedCharacters
  }

  /** A split switch belongs to a capture only if its escape began during that capture. */
  hasObservedAlternateScreenSwitchSince(scanPosition: number): boolean {
    return this.lastAlternateScreenSwitchOffset >= scanPosition
  }

  /** Full reset to a fresh PTY: known-inactive on both screens. */
  reset(): void {
    this.baselineProven = true
    this.scanTail = ''
    this.currentFlags = 0
    this.mainFlags = 0
    this.altFlags = 0
    this.currentKnown = true
    this.mainKnown = true
    this.altKnown = true
    this.mainStack = []
    this.altStack = []
    this.mainStackComplete = true
    this.altStackComplete = true
    this.alternateScreenActive = false
    this.lastAlternateScreenSwitchOffset = -1
    this.modifyOtherKeysState = 0
  }

  /** Snapshots omit Kitty pushes. Mark screens/stacks unproven until snapshot metadata or absolute application output proves flags again. */
  resetForSnapshot(): void {
    // Older snapshots cannot restate modifyOtherKeys; clear dead-app state at shell/process boundaries instead.
    const modifyOtherKeys = this.modifyOtherKeysState
    this.reset()
    this.modifyOtherKeysState = modifyOtherKeys
    this.baselineProven = false
    this.currentKnown = false
    this.mainKnown = false
    this.altKnown = false
    this.mainStackComplete = false
    this.altStackComplete = false
  }

  /** Adopt flags proven at the snapshot sequence boundary; inactive-screen state and push histories remain unknown. */
  restoreSnapshotFlags(flags: number): void {
    const parsed = parseTerminalKittyKeyboardFlags(flags)
    if (parsed === undefined || !this.kittyKeyboard) {
      return
    }
    this.currentFlags = parsed
    this.currentKnown = true
    this.baselineProven = true
  }

  /** Scan snapshot screen selection before owner-proven flags; only demote when the owner supplies evidence, preserving live-tracked state for older hosts. */
  adoptSnapshot(snapshotData: string, provenFlags: number | undefined): void {
    // Fresh mirrors’ initial zero proves nothing about reattached PTYs; demote it before downstream serialization can claim known-inactive flags.
    if (provenFlags !== undefined || !this.baselineProven) {
      this.resetForSnapshot()
    }
    this.scanReplay(snapshotData)
    if (provenFlags !== undefined) {
      this.restoreSnapshotFlags(provenFlags)
    }
  }

  scan(data: string): void {
    this.scanInternal(data, false)
  }

  /** Replayed one-time pushes act as idempotent sets so reconnects cannot grow stacks and strand Option chords in Kitty mode.
   * Stackless replay loses nested push/push/pop history (pop yields 0); repeated and new pushes are byte-identical. */
  scanReplay(data: string): void {
    this.scanInternal(data, true)
  }

  private scanInternal(data: string, replay: boolean): void {
    // Why: unchecked main-process callers can pass a snapshot field that is absent.
    const chunk = typeof data === 'string' ? data : ''
    if (this.scanTail.length === 0 && !chunk.includes('\x1b') && !chunk.includes('\x9b')) {
      return
    }
    const inputOffset = this.scannedCharacters - this.scanTail.length
    this.scannedCharacters += chunk.length
    const input = this.scanTail.length === 0 ? chunk : this.scanTail + chunk
    this.scanTail = this.extractScanTail(input)
    KITTY_MODE_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = KITTY_MODE_RE.exec(input)) !== null) {
      const token = match[0]
      if (token === '\x1bc') {
        // RIS resets kitty state and returns to the main screen.
        const tail = this.scanTail
        this.reset()
        this.scanTail = tail
        this.lastAlternateScreenSwitchOffset = inputOffset + match.index
        continue
      }
      if (token.endsWith('!p')) {
        this.applySoftReset()
        continue
      }
      const screenParams = match[1]
      if (screenParams !== undefined) {
        this.applyScreenSwitch(screenParams, match[2] === 'h', inputOffset + match.index)
        continue
      }
      const kittyPrefix = match[3]
      if (kittyPrefix === undefined) {
        // `CSI > 4 m` and `CSI > 4 ; m` both reset the resource to 0.
        const level = match[5]
        this.modifyOtherKeysState = level ? parseCsiDecimalSlice(level, 0, level.length) : 0
        continue
      }
      if (this.kittyKeyboard) {
        this.applyKittySequence(kittyPrefix.charCodeAt(0), match[4] ?? '', replay)
      }
    }
  }

  private applySoftReset(): void {
    // Mirror DECSTR: clear both screens’ Kitty flags/stacks without switching buffers.
    this.baselineProven = true
    this.currentFlags = 0
    this.mainFlags = 0
    this.altFlags = 0
    this.currentKnown = true
    this.mainKnown = true
    this.altKnown = true
    this.mainStack = []
    this.altStack = []
    this.mainStackComplete = true
    this.altStackComplete = true
  }

  private applyScreenSwitch(params: string, enabled: boolean, offset: number): void {
    const end = params.length
    let segStart = 0
    while (segStart < end) {
      let segEnd = segStart
      let param = 0
      let overflow = false
      while (segEnd < end) {
        const ch = params.charCodeAt(segEnd)
        if (ch === 0x3b) {
          break
        }
        if (param <= 1049) {
          param = param * 10 + (ch - 0x30)
        } else {
          overflow = true
        }
        segEnd++
      }
      if (!overflow && segEnd > segStart && (param === 47 || param === 1047 || param === 1049)) {
        this.lastAlternateScreenSwitchOffset = offset
        // Mirror xterm’s unconditional 47/1047/1049 slot swaps, including repeated enables/disables; carry proof with each numeric slot.
        if (enabled) {
          this.mainFlags = this.currentFlags
          this.mainKnown = this.currentKnown
          this.currentFlags = this.altFlags
          this.currentKnown = this.altKnown
          this.alternateScreenActive = true
        } else {
          this.altFlags = this.currentFlags
          this.altKnown = this.currentKnown
          this.currentFlags = this.mainFlags
          this.currentKnown = this.mainKnown
          this.alternateScreenActive = false
        }
      }
      segStart = segEnd + 1
    }
  }

  private applyKittySequence(prefixCode: number, params: string, replay: boolean): void {
    const end = params.length
    const firstSep = params.indexOf(';')
    const hasSecond = firstSep !== -1
    const first = parseCsiDecimalSlice(params, 0, hasSecond ? firstSep : end)
    const stack = this.alternateScreenActive ? this.altStack : this.mainStack
    if (prefixCode === 0x3e) {
      if (!replay) {
        if (stack.length >= KITTY_STACK_LIMIT) {
          stack.shift()
        }
        stack.push({ flags: this.currentFlags, known: this.currentKnown })
      }
      // A push proves its new absolute flags even when the displaced flags were unknown.
      this.currentFlags = first
      this.currentKnown = true
      this.baselineProven = true
      return
    }
    if (prefixCode === 0x3c) {
      const count = Math.max(1, first || 1)
      let lastPopped: KittyStackFrame | null = null
      for (let i = 0; i < count; i++) {
        const frame = stack.pop()
        if (!frame) {
          lastPopped = null
          break
        }
        lastPopped = frame
        this.currentFlags = frame.flags
        this.currentKnown = frame.known
      }
      if (stack.length === 0) {
        // xterm forces zero on exhaustion. Missing pre-snapshot history can exhaust the mirror early;
        // prove zero only from complete history or a popped frame that itself proves zero.
        this.currentFlags = 0
        const stackComplete = this.alternateScreenActive
          ? this.altStackComplete
          : this.mainStackComplete
        this.currentKnown =
          stackComplete || (lastPopped !== null && lastPopped.known && lastPopped.flags === 0)
      }
      return
    }
    let second = 0
    if (hasSecond) {
      const secondStart = firstSep + 1
      const secondSep = params.indexOf(';', secondStart)
      second = parseCsiDecimalSlice(params, secondStart, secondSep !== -1 ? secondSep : end)
    }
    const mode = hasSecond && second ? second : 1
    if (mode === 1) {
      // An absolute set re-proves the active screen regardless of its baseline.
      this.currentFlags = first
      this.currentKnown = true
      this.baselineProven = true
    } else if (mode === 2) {
      // Relative updates only preserve knowledge; they cannot create it.
      this.currentFlags |= first
    } else if (mode === 3) {
      this.currentFlags &= ~first
    }
  }

  private extractScanTail(input: string): string {
    const tail = terminalModeScanTail(input, KITTY_SCAN_TAIL_LIMIT)
    if (!tail || tail === '\x1b' || tail === '\x1b[' || tail === '\x9b') {
      return tail
    }
    const body = tail.startsWith('\x1b[')
      ? tail.slice(2)
      : tail.startsWith('\x9b')
        ? tail.slice(1)
        : null
    if (body === null) {
      return ''
    }
    return this.isIncompleteSequenceBody(body) ? ownRetainedString(tail) : ''
  }

  private isIncompleteSequenceBody(body: string): boolean {
    const len = body.length
    if (len === 0) {
      return true
    }
    const first = body.charCodeAt(0)
    if (len === 1 && first === 0x21) {
      return true
    }
    let i = first === 0x3c || first === 0x3e || first === 0x3d || first === 0x3f ? 1 : 0
    for (; i < len; i++) {
      const ch = body.charCodeAt(i)
      if ((ch < 0x30 || ch > 0x39) && ch !== 0x3b) {
        return false
      }
    }
    return true
  }
}
