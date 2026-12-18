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
    androidSdkPath
  }
}
