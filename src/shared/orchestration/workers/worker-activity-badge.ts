import type { AgentMessageSender } from '../../agent-session/journal/agent-session-message-source'
import type { AgentMessageSenderView } from '../../agent-session/view/messages/agent-message-presentation'
import {
  sessionWorkerAgentState,
  sessionWorkerAsksCoordinator,
  type OrchestrationSessionWorker
} from '../../orchestration-session-workers'
import type { WorkerDockEntry } from '../dock/worker-dock'

export type WorkerActivityBadge = 'working' | 'idle' | 'coordinator'

export function workerActivityBadgeLabel(
  badge: WorkerActivityBadge,
  t: (key: string, fallback: string) => string
): string {
  switch (badge) {
    case 'working':
      return t('sidebar.cardSlot.working', 'Working')
    case 'idle':
      return t('components.native-chat.workerDock.idle', 'Idle')
    case 'coordinator':
      return t('components.native-chat.workerDock.coordinator', 'Waiting on coordinator')
  }
}

export function sessionWorkerActivityBadge(
  worker: Pick<
    OrchestrationSessionWorker,
    'state' | 'phase' | 'activity' | 'pendingQuestion' | 'backgroundWait'
  >
): WorkerActivityBadge | null {
  if (worker.state !== 'working' || worker.phase) {
    return null
  }
  if (sessionWorkerAsksCoordinator(worker)) {
    return 'coordinator'
  }
  if (!worker.backgroundWait && (!worker.activity || worker.activity === 'unknown')) {
    return null
  }
  return senderActivityBadge(sessionWorkerAgentState(worker))
}

function senderActivityBadge(dot: AgentMessageSenderView['dot']): WorkerActivityBadge | null {
  switch (dot) {
    case 'working':
      return 'working'
    case 'done':
    case 'idle':
    case 'monitoring':
      return 'idle'
    case 'blocked':
    case 'waiting':
    case 'interrupted':
    case 'failed':
    case 'unverifiable':
    case 'unconfirmed':
    case 'permission':
    case undefined:
      return null
  }
}

/** Whether mail came from a worker, listed or not. */
export function isWorkerMailSender(sender: AgentMessageSender | undefined): boolean {
  return sender?.relation === 'worker' || sender?.party.address.startsWith('dispatch:') === true
}

/** The badge of a worker no roster lists: an open chat proves it works, never that it only rests. */
export function unlistedWorkerActivityBadge(
  dot: AgentMessageSenderView['dot']
): WorkerActivityBadge | null {
  return dot === 'working' ? 'working' : null
}

export function workerDockActivityBadge(
  row: Pick<WorkerDockEntry, 'kind' | 'state'>
): WorkerActivityBadge | null {
  if (row.kind !== 'worker') {
    return null
  }
  switch (row.state) {
    case 'running':
      return 'working'
    case 'idle':
      return 'idle'
    case 'waiting':
    case 'coordinator':
      return 'coordinator'
    case 'starting':
    case 'saving':
    case 'failed':
    case 'unexpected':
    case 'stopping':
    case 'unavailable':
    case 'needs-you':
      return null
  }
}
