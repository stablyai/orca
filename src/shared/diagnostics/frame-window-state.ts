/** Main-side window and GPU state read once per recorded long frame; times are epoch ms. */
export type FrameMainWindowState = {
  readAt: number
  window: {
    isVisible: boolean
    isFocused: boolean
    isMinimized: boolean
    backgroundThrottling: boolean
  } | null
  gpu: {
    infoUpdates: number
    lastInfoUpdateAt: number | null
    crashes: number
    lastCrashAt: number | null
  }
}
