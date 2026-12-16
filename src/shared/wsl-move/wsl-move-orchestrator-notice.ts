import type {
  WslMoveOrchestratorNotice,
  WslMoveOrchestratorRecord
} from './wsl-move-orchestrator-types'

/** A notice the window shows now; a `pending` one waits for its move's commit. */
export function wslMoveVisibleNotice(
  record: WslMoveOrchestratorRecord | undefined
): WslMoveOrchestratorNotice | null {
  const notice = record?.notice
  return notice && !(notice.kind === 'moved' && notice.pending) ? notice : null
}
