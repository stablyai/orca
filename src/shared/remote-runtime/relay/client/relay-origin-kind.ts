/** What kind of relay origin a phone's socket reached; diagnostics only, never routing. */
export type RelayOriginKind = 'edge' | 'cell' | 'director' | 'other'

// Classified by the host's first DNS label only, so no relay zone is named here: the relay edge is
// `edge`, a regional cell is `c<N>` (or `relay-c<N>`), and the director is the host the phone was
// paired with as its director.
const CELL_LABEL = /^(?:relay-)?c\d+$/

function hostOf(url: string | undefined): string | null {
  if (!url) {
    return null
  }
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return null
  }
}

export function relayOriginKind(cellUrl: string, directorUrl?: string): RelayOriginKind {
  const host = hostOf(cellUrl)
  if (!host) {
    return 'other'
  }
  if (host === hostOf(directorUrl)) {
    return 'director'
  }
  const label = host.split('.')[0] ?? ''
  if (label === 'edge') {
    return 'edge'
  }
  return CELL_LABEL.test(label) ? 'cell' : 'other'
}
