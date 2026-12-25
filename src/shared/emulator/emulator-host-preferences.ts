import type { GlobalSettings } from '../settings/global-settings-types'

export type EmulatorHostPreferences = Pick<
  GlobalSettings,
  | 'discoverPairedEmulators'
  | 'autoShareProjectEmulators'
  | 'androidProjectDevices'
  | 'mobileEmulatorEnabled'
  | 'mobileEmulatorOpeningMode'
  | 'mobileEmulatorDefaultDeviceUdid'
  | 'mobileEmulatorAndroidClipboardSync'
  | 'mobileEmulatorIosClipboardSync'
  | 'mobileEmulatorAndroidGpu'
  | 'androidSdkPath'
>

export function emulatorHostPreferences(
  settings: EmulatorHostPreferences
): EmulatorHostPreferences {
  const {
    discoverPairedEmulators,
    autoShareProjectEmulators,
    androidProjectDevices,
    mobileEmulatorEnabled,
    mobileEmulatorOpeningMode,
    mobileEmulatorDefaultDeviceUdid,
    mobileEmulatorAndroidClipboardSync,
    mobileEmulatorIosClipboardSync,
    mobileEmulatorAndroidGpu,
    androidSdkPath
  } = settings
  return {
    discoverPairedEmulators,
    autoShareProjectEmulators,
    androidProjectDevices,
    mobileEmulatorEnabled,
    mobileEmulatorOpeningMode,
    mobileEmulatorDefaultDeviceUdid,
    mobileEmulatorAndroidClipboardSync,
    mobileEmulatorIosClipboardSync,
    mobileEmulatorAndroidGpu,
    androidSdkPath
  }
}
