export const ANDROID_GPU_MODES = ['avd', 'auto', 'host'] as const
/** `avd`: the renderer in the AVD's config. `auto`: as `avd`, but the host GPU on macOS when that
 *  config names no renderer. */
export type AndroidGpuMode = (typeof ANDROID_GPU_MODES)[number]

export type EmulatorBootSettings = {
  /** Renderer for AVDs Orca boots on this computer; absent means `auto`. */
  mobileEmulatorAndroidGpu?: AndroidGpuMode
}

export function isAndroidGpuMode(value: unknown): value is AndroidGpuMode {
  return ANDROID_GPU_MODES.some((mode) => mode === value)
}
