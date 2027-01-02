export const EMULATOR_OPENING_PREFERENCES_CAPABILITY = 'emulator.opening-preferences.v1' as const
/** emulator.shutdown honours activeDevice; older servers ignore it and stop whatever session is active. */
export const EMULATOR_SHUTDOWN_ACTIVE_DEVICE_CAPABILITY =
  'emulator.shutdown-active-device.v1' as const
/** A shared workspace's collaborators may attach to its simulator and forward its stream's ports. */
export const EMULATOR_SHARED_WORKSPACE_STREAM_CAPABILITY =
  'emulator.shared-workspace-stream.v1' as const
/** emulator.attach honours gpu; older servers drop it and boot with the AVD's own renderer. */
export const EMULATOR_ANDROID_GPU_CAPABILITY = 'emulator.android-gpu.v1' as const
/** emulator.listTabs and closeTab, closeTab on kill and shutdown, and split on attach. */
export const EMULATOR_TABS_CAPABILITY = 'emulator.tabs.v1' as const
/** emulator.key exists. */
export const EMULATOR_KEY_CAPABILITY = 'emulator.key.v1' as const
/** emulator.type honours sensitive; older servers drop it and put the text in a process's arguments. */
export const EMULATOR_SENSITIVE_TEXT_CAPABILITY = 'emulator.sensitive-text.v1' as const
/** emulator.type honours onScreen; older servers drop it and paste or press hardware keys. */
export const EMULATOR_ON_SCREEN_TEXT_CAPABILITY = 'emulator.on-screen-text.v1' as const
/** Every ax node has a 0..1 frame and emulator.tap honours axOrientation; older servers would tap the wrong spot. */
export const EMULATOR_AX_FRAME_TAP_CAPABILITY = 'emulator.ax-frame-tap.v1' as const
/** emulator.openUrl, emulator.screenshot, and the `shake` button. */
export const EMULATOR_DEVICE_ACTIONS_CAPABILITY = 'emulator.device-actions.v1' as const
/** emulator.keyboard: software keyboard toggle and simulated hardware keyboard. */
export const EMULATOR_KEYBOARD_CONTROLS_CAPABILITY = 'emulator.keyboard-controls.v1' as const
/** emulator.addFile exists, so a dropped file is worth uploading. */
export const EMULATOR_ADD_FILE_CAPABILITY = 'emulator.add-file.v1' as const
/** emulator.repairInput: confirmed restart of a simulator's input services. */
export const EMULATOR_REPAIR_INPUT_CAPABILITY = 'emulator.repair-input.v1' as const
export const EMULATOR_RUNTIME_CAPABILITIES = [
  EMULATOR_OPENING_PREFERENCES_CAPABILITY,
  EMULATOR_SHUTDOWN_ACTIVE_DEVICE_CAPABILITY,
  EMULATOR_SHARED_WORKSPACE_STREAM_CAPABILITY,
  EMULATOR_ANDROID_GPU_CAPABILITY,
  EMULATOR_TABS_CAPABILITY,
  EMULATOR_KEY_CAPABILITY,
  EMULATOR_SENSITIVE_TEXT_CAPABILITY,
  EMULATOR_ON_SCREEN_TEXT_CAPABILITY,
  EMULATOR_AX_FRAME_TAP_CAPABILITY,
  EMULATOR_DEVICE_ACTIONS_CAPABILITY,
  EMULATOR_KEYBOARD_CONTROLS_CAPABILITY,
  EMULATOR_ADD_FILE_CAPABILITY,
  EMULATOR_REPAIR_INPUT_CAPABILITY
] as const
