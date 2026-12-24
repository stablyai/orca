export const ANDROID_GPU_MODES = ['auto', 'host', 'avd'] as const
/** `auto`: the host GPU on macOS, else the AVD's own renderer. `avd`: always the AVD's own. */
export type AndroidGpuMode = (typeof ANDROID_GPU_MODES)[number]

export type EmulatorBootSettings = {
  /** Renderer for AVDs Orca boots on this computer; absent means `auto`. */
  mobileEmulatorAndroidGpu?: AndroidGpuMode
}

export function isAndroidGpuMode(value: unknown): value is AndroidGpuMode {
  return ANDROID_GPU_MODES.some((mode) => mode === value)
}
