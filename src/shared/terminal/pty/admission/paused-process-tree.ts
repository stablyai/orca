/** A runaway process tree the terminal daemon paused; it stays paused until someone resumes or kills it. */
export type PausedProcessTree = {
  id: string
  sessionId: string
  pausedAt: number
  processCount: number
  /** The terminal's title, when the host still knows the terminal. */
  title?: string
}

export type PausedProcessTreeAction = 'resume' | 'kill'

/** An unsettled tree stays paused and listed; one not found was already settled or has exited. */
export type PausedProcessTreeOutcome = 'settled' | 'unsettled' | 'not-found'
