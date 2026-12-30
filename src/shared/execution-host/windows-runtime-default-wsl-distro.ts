import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from './execution-host'
import { normalizeGlobalWindowsRuntimeDefault } from './project-runtime-preference'
import type { GlobalSettings } from '../settings/global-settings-types'

/**
 * The WSL distro a Windows desktop's new work starts in: the Windows runtime default's distro, while
 * this computer is the focused host. Null anywhere else, so a focused server keeps its own default.
 */
export function windowsRuntimeDefaultWslDistro(
  settings: Pick<GlobalSettings, 'localWindowsRuntimeDefault'> | null | undefined,
  focusedHostId: ExecutionHostId | undefined,
  isWindowsDesktop: boolean
): string | null {
  if (!isWindowsDesktop || focusedHostId !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const runtimeDefault = normalizeGlobalWindowsRuntimeDefault(settings?.localWindowsRuntimeDefault)
  return runtimeDefault.kind === 'wsl' ? runtimeDefault.distro || null : null
}
