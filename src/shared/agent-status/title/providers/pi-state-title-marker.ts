import type { AgentStatus } from '../agent-title-core'

/** One state-marker table serves detection, display normalization and stale-title clearing. OMP 17.2.12 replaced braille
 * with static markers on WSL/ConPTY’s slow repaint path (#13890, #8014); future protocol changes belong here. */
const PI_STATE_MARKER_STATUS = {
  ':': 'working',
  '!': 'permission',
  '>': 'idle'
} as const satisfies Record<string, AgentStatus>

export type PiStateMarker = keyof typeof PI_STATE_MARKER_STATUS

export const PI_STATE_MARKERS = Object.keys(PI_STATE_MARKER_STATUS) as PiStateMarker[]

/** Marker a stale working title is rewritten to; see {@link clearPiStateWorkingMarker}. */
const PI_IDLE_MARKER = '>' satisfies PiStateMarker

function escapeForCharacterClass(marker: string): string {
  return marker.replace(/[\\\]^-]/g, '\\$&')
}

// Token boundaries allow wrapper prefixes; require marker whitespace to preserve legacy disabled π: titles as idle.
const PI_STATE_TITLE_RE = new RegExp(
  `(?:^|[\\s|])(π|Pi|OMP)[ \\t]+([${PI_STATE_MARKERS.map(escapeForCharacterClass).join('')}])(?=\\s|$)`,
  'gu'
)

// OMP's `tui.titlePrefix` glyph and/or a `wrapper | `; words, a spinner or another agent's status glyph before the marker are that agent's task text.
const PI_STATE_TITLE_LEAD_RE =
  /^(?:[^\u2800-\u28ff\u25d0-\u25d3]*\|)?\s*(?:[^\p{L}\p{N}\s|.*\u23f2\u25b2\u25c7\u270b\u2726\u2733\u2800-\u28ff\u25d0-\u25d3]+\s+)?$/u

type PiStateTitleMatch = {
  brand: string
  brandIndex: number
  marker: PiStateMarker
  markerIndex: number
}

/** The first leading marker owns state; the opaque label may contain wrapper separators and further marker-shaped text. */
function matchPiStateTitle(title: string): PiStateTitleMatch | null {
  PI_STATE_TITLE_RE.lastIndex = 0
  let match = PI_STATE_TITLE_RE.exec(title)
  while (match !== null) {
    const marker = match[2]
    const brandIndex = match.index + match[0].indexOf(match[1])
    if (
      (marker === ':' || marker === '!' || marker === '>') &&
      PI_STATE_TITLE_LEAD_RE.test(title.slice(0, brandIndex))
    ) {
      return {
        brand: match[1],
        brandIndex,
        marker,
        markerIndex: match.index + match[0].length - 1
      }
    }
    match = PI_STATE_TITLE_RE.exec(title)
  }
  return null
}

/** Status a Pi/OMP native state title asserts, or null when the title carries no marker. */
export function getPiStateTitleStatus(title: string): AgentStatus | null {
  const match = matchPiStateTitle(title)
  return match ? PI_STATE_MARKER_STATUS[match.marker] : null
}

/** Clear stale working markers to idle; null lets callers continue their other stripping passes. */
export function clearPiStateWorkingMarker(title: string): string | null {
  const match = matchPiStateTitle(title)
  if (!match || PI_STATE_MARKER_STATUS[match.marker] !== 'working') {
    return null
  }
  return `${title.slice(0, match.markerIndex)}${PI_IDLE_MARKER}${title.slice(match.markerIndex + 1)}`
}

/** The state marker owns identity too; its label may mention another agent. */
export function getPiStateTitleBrand(title: string): 'Pi' | 'OMP' | null {
  const match = matchPiStateTitle(title)
  return match ? (match.brand === 'OMP' ? 'OMP' : 'Pi') : null
}

/** {@link getPiStateTitleBrand} for readiness and send routing; every state-marker read now requires the leading brand. */
export function getLeadingPiStateTitleBrand(title: string): 'Pi' | 'OMP' | null {
  return getPiStateTitleBrand(title)
}

/** Rebrand only the protocol prefix, preserving wrappers and the opaque session label. */
export function rebrandPiStateTitle(title: string, brand: string): string | null {
  const match = matchPiStateTitle(title)
  if (!match) {
    return null
  }
  return (
    title.slice(0, match.brandIndex) + brand + title.slice(match.brandIndex + match.brand.length)
  )
}
