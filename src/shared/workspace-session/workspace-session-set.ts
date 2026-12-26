import type { WindowViewRecord } from '../workspace-layout/persistence/window-view-record'

/** A full partition save. */
export type WorkspaceSessionSetOptions = {
  /** Main-owned layouts: the window's view record of the partition (the snapshot carries no layout fields). */
  view?: WindowViewRecord
}

export type WorkspaceSessionSetResult = { status: 'applied' | 'skipped' }
