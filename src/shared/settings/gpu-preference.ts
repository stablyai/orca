export const GPU_PREFERENCES = ['auto', 'low-power', 'high-performance'] as const

/** Which GPU a dual-GPU machine should run Orca on; applied at startup. */
export type GpuPreference = (typeof GPU_PREFERENCES)[number]

export type GpuPreferenceSettings = {
  /** Windows/macOS: applied at startup via Chromium switch and, on Windows, the per-app graphics registry value. */
  gpuPreference?: GpuPreference
}

/** What this desktop process launched with (null when it ignored the setting, e.g. safe graphics) and the GPU it renders on. */
export type GpuPreferenceStatus = {
  launchedWith: GpuPreference | null
  activeGpuName: string | null
}

export const DEFAULT_GPU_PREFERENCE: GpuPreference = 'auto'

export function normalizeGpuPreference(value: unknown): GpuPreference {
  return GPU_PREFERENCES.find((preference) => preference === value) ?? DEFAULT_GPU_PREFERENCE
}

/** Linux has no per-app GPU switch Chromium honours, so the setting is offered only here. */
export function isGpuPreferenceSupportedPlatform(platform: string): boolean {
  return platform === 'win32' || platform === 'darwin'
}
