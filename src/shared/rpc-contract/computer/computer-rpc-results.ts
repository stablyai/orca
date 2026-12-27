import type { ComputerUsePermissionSetupResult } from '#shared/computer/computer-use-permissions-types'
import type {
  ComputerActionResult,
  ComputerLaunchAppResult,
  ComputerListAppsResult,
  ComputerListWindowsResult,
  ComputerProviderCapabilities,
  ComputerSnapshotResult
} from '#shared/computer/computer-use-runtime-types'

export type ComputerRpcResults = {
  'computer.capabilities': ComputerProviderCapabilities
  'computer.click': ComputerActionResult
  'computer.drag': ComputerActionResult
  'computer.getAppState': ComputerSnapshotResult
  'computer.hotkey': ComputerActionResult
  'computer.launchApp': ComputerLaunchAppResult
  'computer.listApps': ComputerListAppsResult
  'computer.listWindows': ComputerListWindowsResult
  'computer.pasteText': ComputerActionResult
  'computer.performSecondaryAction': ComputerActionResult
  'computer.permissions': ComputerUsePermissionSetupResult
  'computer.pressKey': ComputerActionResult
  'computer.scroll': ComputerActionResult
  'computer.setValue': ComputerActionResult
  'computer.typeText': ComputerActionResult
}
