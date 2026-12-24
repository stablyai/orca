import {
  getPtyOwnerHostColors,
  getPtyOwnerLauncherTheme,
  resolvePtyOwnerColorQueryColors,
  sameThemeColors,
  type PtyOwnerLauncherTheme
} from './pty-owner-color-query-colors'
import type { PtyStartupIngressIntent } from './pty-startup-ingress-intent'
import { COLOR_SCHEME_QUERY, type PtyStartupQuery } from './pty-startup-query'
import {
  TerminalOscColorOverrideTracker,
  type TerminalOsc133MarkerSink,
  type TerminalOscColorOverrideBase
} from '../../protocol/queries/terminal-osc-color-override-tracker'
import {
  cssColorToOscRgb,
  terminalOscColorQueryReplies,
  type TerminalOscColorQueryReplyColors,
  type TerminalOscColorQuerySlot
} from '../../protocol/queries/terminal-osc-color-reply'
import {
  MAX_APPEARANCE_OSC_BODY_CHARS,
  SPECIAL_COLOR_IDENTS,
  terminalOscAppearanceSets,
  type TerminalOscAppearanceEntry
} from '../../protocol/queries/terminal-osc-appearance-query'
import {
  formatXColorRgbSpec,
  parseXColorSpec,
  terminalColorSchemeReport,
  terminalViewColorQueryReplyColors,
  type TerminalViewAttributes
} from '../../protocol/queries/terminal-view-attributes'

const MAX_QUERY_CANDIDATE_CHARS = 64
// Room for the `ESC ] 4 ;` prefix and terminator around the longest palette body.
const MAX_APPEARANCE_QUERY_CANDIDATE_CHARS = MAX_APPEARANCE_OSC_BODY_CHARS + 16

/** `answer`'s verdict for a query this owner leaves to the host-wide responders, as an unpinned PTY's owner does. */
export const HOST_ANSWERS_QUERY = Symbol('host answers query')

/** What one PTY's owner reports for OSC 10/11: the theme, with anything the app set on top. */
export class PtyOwnerColorQueryReplies {
  private readonly overrides: TerminalOscColorOverrideTracker
  // Pushes replace every client's theme object, so the key is recomputed only when the selected palette object changes.
  private paletteKeyFor: { attributes?: TerminalViewAttributes; key: string } = { key: '' }

  constructor(
    private readonly intent: PtyStartupIngressIntent | undefined,
    private readonly resolveHostColors: () => TerminalOscColorQueryReplyColors | null = getPtyOwnerHostColors,
    commandMarkers?: TerminalOsc133MarkerSink,
    private readonly suppressColorQueryReplies = false
  ) {
    this.overrides = new TerminalOscColorOverrideTracker(this.ownsAppearance, commandMarkers)
  }

  get suppressesReplies(): boolean {
    return this.suppressColorQueryReplies || this.intent?.suppressColorQueryReplies === true
  }

  /** A launcher-pinned PTY's owner is its only theme responder, so viewers and the host never answer it. */
  get ownsAppearance(): boolean {
    return !this.suppressesReplies && this.intent?.launcherColors !== undefined
  }

  /** Held torn candidates are bounded; a torn palette query of every slot must still be held, or the viewers would
   *  answer it with another theme. */
  holdsCandidate(candidate: string): boolean {
    return (
      candidate.length <=
      (this.ownsAppearance || this.suppressesReplies
        ? MAX_APPEARANCE_QUERY_CANDIDATE_CHARS
        : MAX_QUERY_CANDIDATE_CHARS)
    )
  }

  /** Torn CSI is released at barriers unless it can still become the ?996n this owner answers for the PTY's life;
   *  a held prefix is only invisible control bytes, while releasing it would let the viewers answer the query. */
  releasesTornCsi(pending: string | undefined): boolean {
    return (
      !!pending?.startsWith('\x1b[') &&
      !(this.ownsAppearance && COLOR_SCHEME_QUERY.startsWith(pending))
    )
  }

  /** The SETs of a mixed OSC, which the viewers paint with whether or not its replies landed. */
  forwardedSets(query: PtyStartupQuery): string {
    return query.kind === 'appearance' ? terminalOscAppearanceSets(query.entries) : ''
  }

  /** What to emit in the query's place once answered (its SETs, for a mixed OSC), null when unanswered, or
   *  HOST_ANSWERS_QUERY when it is not this owner's to answer. Answered means the first reply landed (a failed write
   *  stops the rest in order) or a pinned query was consumed silently, since silence beats another theme's
   *  contradicting answer. */
  answer(
    query: PtyStartupQuery,
    deliver: (reply: string) => boolean
  ): string | null | typeof HOST_ANSWERS_QUERY {
    switch (query.kind) {
      case 'match': {
        const replies = this.suppressesReplies ? null : this.replies(query.slots)
        return !replies || (replies.length > 0 && deliverAll(replies, deliver)) ? '' : null
      }
      case 'appearance': {
        if (this.suppressesReplies) {
          return this.forwardedSets(query)
        }
        const replies = this.appearanceReplies(query.entries)
        if (!replies) {
          return HOST_ANSWERS_QUERY
        }
        return deliverAll(replies, deliver) ? this.forwardedSets(query) : null
      }
      case 'color-scheme':
        return deliverAll(this.colorSchemeReplies(), deliver) ? '' : null
      case 'kitty':
      case 'partial':
      case 'none':
        return null
    }
  }

  /** Every byte the PTY emits, so app-set colours are seen in stream order. */
  observe(data: string): void {
    this.overrides.scan(data, () => this.overrideBase())
  }

  replies(slots: readonly TerminalOscColorQuerySlot[]): readonly string[] {
    return terminalOscColorQueryReplies(this.currentColors(), slots) ?? []
  }

  /** ?996n from the current foreground/background luminance, as xterm reports it. */
  private colorSchemeReplies(): readonly string[] {
    const colors = this.currentColors()
    const foreground = parseXColorSpec(cssColorToOscRgb(colors.foreground) ?? '')
    const background = parseXColorSpec(cssColorToOscRgb(colors.background) ?? '')
    return foreground && background ? [terminalColorSchemeReport(foreground, background)] : []
  }

  /** Left to right, as xterm runs them: a SET earlier in the sequence shows in a later query's reply. Each slot
   *  replies under its own OSC number; palette and cursor stay silent without a live launcher's palette, while a
   *  lapsed pin's unanswerable query (null) passes on to the host-wide responders. */
  private appearanceReplies(
    entries: readonly TerminalOscAppearanceEntry[]
  ): readonly string[] | null {
    const { attributes, lapsed } = this.appearancePalette()
    let unanswered = false
    const replies = entries.flatMap((entry) => {
      if (entry.spec !== '?') {
        const target =
          entry.kind === 'palette' ? `4;${entry.index}` : SPECIAL_COLOR_IDENTS[entry.slot]
        this.observe(`\x1b]${target};${entry.spec}\x07`)
        return []
      }
      const colors = this.currentColors()
      if (entry.kind === 'palette') {
        const rgb =
          this.overrides.resolvedPaletteColor(entry.index) ?? attributes?.ansi[entry.index]
        unanswered ||= !rgb
        return rgb ? [`\x1b]4;${entry.index};${formatXColorRgbSpec(rgb)}\x1b\\`] : []
      }
      if (entry.slot === 'cursor') {
        const cursor = this.overrides.resolvedCursor() ?? attributes?.cursor
        unanswered ||= !cursor
        return cursor ? [`\x1b]12;${formatXColorRgbSpec(cursor)}\x1b\\`] : []
      }
      return terminalOscColorQueryReplies(colors, [entry.slot === 'foreground' ? 10 : 11]) ?? []
    })
    return lapsed && unanswered ? null : replies
  }

  /** A lapsed keyed pin keeps its launch palette only while it matches the colours now answered. */
  private appearancePalette(): { attributes?: TerminalViewAttributes; lapsed: boolean } {
    const intent = this.intent
    const live = this.launcherTheme()
    if (live || intent?.launcherKey === undefined) {
      return { attributes: live?.attributes, lapsed: false }
    }
    const launch = intent.launcherAttributes
    const matches =
      launch && sameThemeColors(terminalViewColorQueryReplyColors(launch), this.themeColors())
    return { attributes: matches ? launch : undefined, lapsed: true }
  }

  private currentColors(): TerminalOscColorQueryReplyColors {
    return this.overrides.resolve(this.overrideBase())
  }

  /** The viewer repaints, dropping app-set colours, when the palette or cursor changes as well as the colours. */
  private overrideBase(): TerminalOscColorOverrideBase {
    const { attributes } = this.appearancePalette()
    if (this.paletteKeyFor.attributes !== attributes) {
      const key = attributes ? JSON.stringify([attributes.ansi, attributes.cursor]) : ''
      this.paletteKeyFor = { attributes, key }
    }
    return { colors: this.themeColors(), paletteKey: this.paletteKeyFor.key }
  }

  private themeColors(): TerminalOscColorQueryReplyColors {
    return resolvePtyOwnerColorQueryColors(
      this.resolveHostColors(),
      this.intent?.colors,
      this.launcherTheme()?.colors
    )
  }

  /** A keyed pin follows its client's latest push and lapses to the host-wide theme once that client is gone. */
  private launcherTheme(): PtyOwnerLauncherTheme | undefined {
    const intent = this.intent
    if (intent?.launcherKey !== undefined) {
      return getPtyOwnerLauncherTheme(intent.launcherKey)
    }
    return intent?.launcherColors
      ? { colors: intent.launcherColors, attributes: intent.launcherAttributes }
      : undefined
  }
}

function deliverAll(replies: readonly string[], deliver: (reply: string) => boolean): boolean {
  return replies.findIndex((reply) => !deliver(reply)) !== 0
}
