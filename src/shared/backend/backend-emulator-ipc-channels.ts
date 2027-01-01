export const EMULATOR_IPC_CHANNELS = [
  'emulator:frameStreamStart',
  'emulator:frameStreamStop',
  'emulator:videoStreamStart',
  'emulator:videoStreamStop',
  'emulator:scrcpyKeyboard'
] as const

export const BACKEND_EMULATOR_INVOKES = [...EMULATOR_IPC_CHANNELS, 'emulator:scrcpyTouch'] as const
export const BACKEND_EMULATOR_PUSHES = [
  'emulator:frameStreamFrame',
  'emulator:frameStreamError',
  'emulator:videoStreamMeta',
  'emulator:videoStreamFrame'
] as const
