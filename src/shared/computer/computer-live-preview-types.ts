/** The window a chat's agent last observed or acted on through `orca computer`, as its host saw it. */
export type ComputerLivePreviewTarget = {
  /** Changes only when the chat moves to another window, so a frame names the target it shows. */
  revision: number
  appName: string
  windowId: number
  windowTitle: string
  /** How long ago, on the host's clock, the agent last used this window. */
  ageMs: number
}

export type ComputerLivePreviewFrame = {
  data: string
  format: 'png' | 'jpeg'
  width: number
  height: number
}

export type ComputerLivePreviewUnavailableReason =
  | 'window_closed'
  | 'window_hidden'
  | 'permission_denied'
  | 'screen_locked'
  | 'unsupported'
  | 'capture_failed'

export type ComputerLivePreviewState =
  /** This chat has not used computer use on this host, or its target expired. */
  | { state: 'idle' }
  /** `frame` is absent when the caller asked for the target alone. */
  | { state: 'live'; target: ComputerLivePreviewTarget; frame?: ComputerLivePreviewFrame }
  | {
      state: 'unavailable'
      target: ComputerLivePreviewTarget
      reason: ComputerLivePreviewUnavailableReason
    }
