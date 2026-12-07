import type { AgentStatus } from '../../agent-status/title/agent-title-core'
import type { ProgramActivityChange } from '../../agent-status/transport/agent-status-osc'

export type TerminalTitleTrackerChunkOptions = {
  titleScanData?: string
  /** Pre-extracted OSC titles from `titleScanData`; skips re-running `extractAllOscTitleEntries`. */
  preScannedTitles?: readonly { title: string; end: number }[]
  /** Pre-computed `data.includes('\x1b]')` check shared with the caller. */
  containsOscIntroducer?: boolean
  mode2031PendingSubscribe?: boolean
  /** The chunk's OSC 7501 activity changes, offsets in `data`; applied in byte order with its titles. */
  programActivity?: readonly ProgramActivityChange[]
}

export type TerminalTitleTracker = {
  /** Feed one raw PTY chunk; titles are applied synchronously in byte order. */
  handleChunk: (data: string, options?: TerminalTitleTrackerChunkOptions) => void
  /** Parse fabricated spinner title/BEL frames statelessly so they cannot corrupt real cross-chunk escapes. */
  applySyntheticTitleFrame: (frame: string, namedCodexStatus?: 'idle' | 'working') => void
  /** Seed a mid-session tracker once without callbacks; observed/seeded live state wins. */
  seedInitialTitle: (rawTitle: string) => void
  /** The stream lost the program's OSC 7501 reports (a data gap): titles classify again. */
  endProgramActivity: () => void
  /** Restore the status consumed by the latest exit candidate when process evidence disproves it. */
  restoreLastAgentExit: (confirmedStatus?: AgentStatus) => AgentStatus | null
  /** The agent's end was proven elsewhere: its last status stops standing, silently. */
  forgetAgentStatus: () => void
  /** Last PTY title before synthetic status frames replace it. */
  getLastNativeTitle: () => string | null
  /** Last title surfaced through onTitle, after normalization. */
  getLastNormalizedTitle: () => string | null
  /** A thinning transport owns transient scans while bytes may be gapped. Keep title scans; reset transient carries when authority returns. */
  setTransientFactScanningSuppressed: (suppressed: boolean) => void
  /** Enable consumer-only bell, PR-link, and mode-2031 scans without resetting title state. */
  setTransientSideEffectScanningEnabled: (enabled: boolean) => void
  /** Cancel the stale-title timer and clear accumulated tracker state. */
  dispose: () => void
}
