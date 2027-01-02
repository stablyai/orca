export const RUN_CHECKPOINT_NOTE_LIMIT = 4096

export type RunCheckpoint = {
  revision: number
  savedAt: string
  note: string
  taskId: string | null
}

export type RunCheckpointView = {
  runId: string
  revision: number
  saved: RunCheckpoint | null
  currentTask: {
    id: string
    status: string
    dispatchId: string | null
    remotePlacement: 'reserved' | 'accepted' | null
  } | null
  coordinatorChanged: boolean
  taskChanged: boolean
}
