import type { AgentStatus } from './agent-title-core'
import { detectAgentStatusFromTitle } from './agent-title-status'

/** Where a working agent settled: at rest, or on a prompt that needs the user. */
export type AgentIdleStatus = Exclude<AgentStatus, 'working'>

type TitleObservationOptions = {
  /** The stale timer cleared the title without proving turn completion. */
  staleWorkingTitleClear?: true
  hookStatus?: AgentStatus
}

/** Explicit OSC 7501 activity outranks glyphs; classify titles only without a program report. */
export function createAgentStatusTracker(
  onBecameIdle?: (
    title: string,
    meta: { status: AgentIdleStatus; staleWorkingTitleClear?: true }
  ) => void,
  onBecameWorking?: () => void,
  onAgentExited?: () => void,
  initialTitle?: string
): {
  handleTitle: (title: string, options?: TitleObservationOptions) => void
  handleProgramActivity: (activity: AgentStatus | null) => void
  /** Adopt replayed activity without edges, as replayed titles move no status. */
  seedProgramActivity: (activity: AgentStatus | null) => void
  seedTitle: (title: string) => void
  restoreLastExit: (confirmedStatus?: AgentStatus) => AgentStatus | null
  /** The agent's end was proven elsewhere: no status stands, and no edge fires. */
  forgetStatus: () => void
  reset: () => void
} {
  // Restore a silent baseline so hidden agents can still emit their later idle transition.
  let lastStatus: AgentStatus | null =
    initialTitle !== undefined ? detectAgentStatusFromTitle(initialTitle) : null
  let restorableExitStatus: AgentStatus | null = null
  let programActivity: AgentStatus | null = null
  let lastTitle = initialTitle ?? ''

  function transition(
    newStatus: AgentStatus | null,
    title: string,
    options?: TitleObservationOptions
  ): void {
    if (newStatus !== null) {
      restorableExitStatus = null
    }
    const hookSettled =
      options?.hookStatus === 'idle' && newStatus === 'idle' && lastStatus !== 'idle'
    if (
      newStatus !== null &&
      newStatus !== 'working' &&
      (lastStatus === 'working' || hookSettled)
    ) {
      onBecameIdle?.(title, {
        status: newStatus,
        ...(options?.staleWorkingTitleClear ? { staleWorkingTitleClear: true } : {})
      })
    }
    if (lastStatus !== 'working' && newStatus === 'working') {
      onBecameWorking?.()
    }
    // A shell title after idle/permission proves exit; during work it may be transient.
    if (lastStatus !== null && lastStatus !== 'working' && newStatus === null) {
      restorableExitStatus = lastStatus
      lastStatus = null
      onAgentExited?.()
    }
    if (newStatus !== null) {
      lastStatus = newStatus
    }
  }

  return {
    handleTitle(title, options): void {
      lastTitle = title
      transition(
        programActivity ?? options?.hookStatus ?? detectAgentStatusFromTitle(title),
        title,
        options
      )
    },
    handleProgramActivity(activity: AgentStatus | null): void {
      programActivity = activity
      // Why no transition on null: the program stopped reporting, so the next title decides.
      if (activity !== null) {
        transition(activity, lastTitle)
      }
    },
    seedProgramActivity(activity: AgentStatus | null): void {
      programActivity = activity
      // The restored state is the baseline later live edges compare against.
      if (activity !== null) {
        lastStatus = activity
        restorableExitStatus = null
      }
    },
    seedTitle(title: string): void {
      lastTitle = title
      lastStatus = programActivity ?? detectAgentStatusFromTitle(title)
      restorableExitStatus = null
    },
    restoreLastExit(confirmedStatus?: AgentStatus): AgentStatus | null {
      const restoredStatus = confirmedStatus ?? (lastStatus === null ? restorableExitStatus : null)
      if (restoredStatus !== null) {
        lastStatus = restoredStatus
      }
      restorableExitStatus = null
      return restoredStatus
    },
    forgetStatus(): void {
      lastStatus = null
      restorableExitStatus = null
    },
    reset(): void {
      lastStatus = null
      restorableExitStatus = null
      programActivity = null
      lastTitle = ''
    }
  }
}
