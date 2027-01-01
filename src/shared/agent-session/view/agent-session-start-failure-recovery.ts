import type * as React from 'react'
import { agentSessionComposerStartFailureId } from '../failures/agent-session-composer-start-failure'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import type { AgentSessionHostExecutionFields } from '../lifecycle/agent-session-host-execution-fields'
import { rowsBesideStreamedText } from './structured-agent-session-streamed-text-rows'

// A start that runs no turn writes no row, so its recovery is remembered here past the agent going idle.
const recovered = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function markRecovered(itemId: string): void {
  if (!recovered.has(itemId)) {
    recovered.add(itemId)
    listeners.forEach((listener) => listener())
  }
}

/** Each client passes its own React, since the phone bundles another copy. */
export function createUseAgentSessionStartFailureId({
  useEffect,
  useMemo,
  useSyncExternalStore
}: Pick<typeof React, 'useEffect' | 'useMemo' | 'useSyncExternalStore'>) {
  /** The failed start to say above the composer; give it the live tail, never an older window. */
  return function useAgentSessionStartFailureId(live: {
    items: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
    phase: AgentSessionHostExecutionFields['hostExecutionPhase'] | null
  }): string | null {
    const { submissions, phase } = live
    const rows = rowsBesideStreamedText(live.items)
    const failedId = useMemo(
      () => agentSessionComposerStartFailureId(rows, submissions),
      [rows, submissions]
    )
    const isRecovered = (): boolean => failedId !== null && recovered.has(failedId)
    const over = useSyncExternalStore(subscribe, isRecovered, isRecovered)
    useEffect(() => {
      if (failedId !== null && phase === 'ready') {
        markRecovered(failedId)
      }
    }, [failedId, phase])
    return over || phase ? null : failedId
  }
}
