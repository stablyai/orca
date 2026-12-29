/** How endless CSS animations run in this launch; it can't change until the next one. */
export const ANIMATION_OFFLOAD_STATES = [
  // Stock Electron, or hardware acceleration is off.
  'unsupported',
  'off',
  // Turned on, but held back after GPU crashes in this app version.
  'paused',
  'active'
] as const
export type AnimationOffloadState = (typeof ANIMATION_OFFLOAD_STATES)[number]

export type AnimationOffloadStatus = {
  state: AnimationOffloadState
  /** The next launch stays off after GPU crashes until the user turns it on again. */
  pausedAfterCrash: boolean
  killSwitched: boolean
}

export const ANIMATION_OFFLOAD_STATUS_CHANNEL = 'app:animationOffload:getStatus'
