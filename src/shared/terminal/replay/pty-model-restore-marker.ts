/** Dedicated main→renderer restore markers avoid ambiguous empty data chunks left by OSC-9999 stripping,
 * which could spuriously restore visible panes. Delivery-only: remote transports never see this channel. */
export type PtyModelRestoreReason = 'hidden-drop' | 'unhide' | 'pending-cap' | 'delivery-heal'

export type PtyModelRestoreNeededEvent = {
  id: string
  reason: PtyModelRestoreReason
  /** Main's PTY output sequence at emit time — everything at or before this
   *  point is only recoverable from the model snapshot. */
  markerSeq?: number
  /** Hidden-delivery drop episode this marker reports (gate markers only). A
   *  repeat for an episode the renderer already disclosed as lost is the same gap. */
  hiddenDropEpisode?: number
  /** 'unhide' only: every byte this episode dropped, when few enough to replay instead of a snapshot. */
  hiddenTail?: PtyHiddenOutputTail
  /** 'unhide' only: the dropped bytes drew inline images, which no snapshot carries. */
  droppedInlineImage?: true
}

/** Hidden-dropped bytes in main's raw seq domain; both ends sit at an escape boundary. */
export type PtyHiddenOutputTail = {
  data: string
  startSeq: number
  endSeq: number
  /** PTY grid the bytes were produced for. */
  cols: number
  rows: number
}

/** Main reports hidden output at most this often, so one notice stands for output until this long after it. */
export const HIDDEN_OUTPUT_ACTIVITY_NOTICE_INTERVAL_MS = 5_000
