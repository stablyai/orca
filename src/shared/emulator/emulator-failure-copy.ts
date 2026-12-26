// One English table for Mobile Emulator setup/attach failures: main builds the English text, the renderer translates by code.
export const EMULATOR_FAILURE_COPY = {
  disabled: 'Mobile Emulator is disabled in Settings.',
  notAvailable: 'Mobile Emulator is not available.',
  noSession: 'No emulator session is active',
  noDeviceSpecified:
    'No emulator device specified. Choose a default device in Settings > Mobile Emulator or pass a device.',
  workspaceChanged: 'The workspace changed while the emulator was starting. Reattach the emulator.',
  noIosSimulators: 'No iOS simulators found. Add one in Xcode Settings > Platforms.',
  simctlUnavailable: 'xcrun simctl is unavailable.',
  simulatorNotResponding:
    'The simulator stopped responding (simctl {{command}} timed out). Restart the simulator, then try again.',
  simulatorToolsUnavailable:
    'Xcode Simulator tools are unavailable. Install full Xcode, open it once, then select it with `sudo xcode-select --switch /Applications/Xcode.app/Contents/Developer`.',
  requiresMacosXcode: 'iOS Simulator requires macOS with Xcode Command Line Tools.',
  requiresMacos14: 'iOS Simulator requires macOS 14 or later.',
  simulatorNotFound:
    'Simulator {{udid}} not found. Create one via Xcode > Window > Devices and Simulators.',
  simulatorBootCommandFailed:
    'The iOS Simulator boot command in Settings > Mobile Emulator failed: {{detail}}',
  simulatorBootTimeout: 'The simulator did not finish booting in time. Try again.',
  serveSimUnavailable: 'serve-sim is unavailable.',
  serveSimNoEndpoints: 'serve-sim did not return stream endpoints.',
  serveSimEndpointUnreachable: 'serve-sim started but its stream endpoint is not reachable.',
  deviceHubInputBlocked:
    "Xcode's Device Hub or another automation tool has taken over input for this simulator, so taps and typing may not reach it. Quit that tool and attach the simulator again, or use Repair input in the emulator pane.",
  simulatorChanged:
    'This workspace is no longer using that simulator, so nothing was changed. Try again on the current one.',
  noAppForUrl: 'No app on this device can open that link.',
  androidSdkMissing: 'Android SDK not found. Install Android Studio and set ANDROID_HOME.',
  adbUnavailable: 'adb is unavailable.',
  noAndroidDevices: 'No Android devices or AVDs found. Create one in Android Studio.',
  androidDeviceNotRunning: 'Android device "{{device}}" is not running. Boot it first.',
  unknownDeviceOrAvd: '"{{device}}" is not a running device or a known AVD.',
  avdBootTimeout: 'AVD "{{avdName}}" did not finish booting in time.',
  avdExitedBeforeBoot: 'AVD "{{avdName}}" stopped before it finished booting: {{detail}}',
  scrcpyDownloadFailed: 'Could not download scrcpy server: {{detail}}',
  scrcpyServerInvalid: 'Downloaded scrcpy server was invalid or truncated.',
  foldersUnsupported: 'Folders cannot be added to a device.',
  uninstallableFile: '{{extension}} files cannot be installed here.',
  androidAppOnIos: 'Android apps cannot run on an iOS Simulator.',
  iosAppOnAndroid: 'iOS apps cannot run on an Android emulator.',
  droppedFileMissing: 'File not found.',
  noFilesStorage: 'This simulator has no Files storage.',
  mediaScanFailed: 'Saved {{name}}, but Photos may not show it: the media scan failed.'
} as const

export type EmulatorFailureCode = keyof typeof EMULATOR_FAILURE_COPY

export type EmulatorFailureParams = Record<string, string>

/** Wire shape for availability messages: `message` stays English for older readers. */
export type EmulatorCodedMessage = {
  message: string
  messageCode?: string
  messageParams?: EmulatorFailureParams
}

// Thrown errors reach clients as only `{ code, message }`, so match the message within its operational code.
const COPY_CODES_BY_ERROR_CODE: Readonly<Record<string, readonly EmulatorFailureCode[]>> = {
  emulator_disabled: ['disabled'],
  emulator_no_active: ['noSession', 'workspaceChanged', 'simulatorChanged'],
  emulator_device_not_found: [
    'noDeviceSpecified',
    'simulatorNotFound',
    'androidDeviceNotRunning',
    'unknownDeviceOrAvd'
  ],
  emulator_simctl_unavailable: ['simulatorToolsUnavailable'],
  emulator_not_macos: ['requiresMacosXcode'],
  emulator_helper_failed: [
    'simulatorBootCommandFailed',
    'simulatorBootTimeout',
    'serveSimNoEndpoints',
    'serveSimEndpointUnreachable',
    'avdBootTimeout',
    'avdExitedBeforeBoot',
    'scrcpyDownloadFailed',
    'scrcpyServerInvalid'
  ],
  emulator_input_blocked: ['deviceHubInputBlocked'],
  emulator_url_unhandled: ['noAppForUrl'],
  emulator_unsupported: [
    'requiresMacos14',
    'foldersUnsupported',
    'uninstallableFile',
    'androidAppOnIos',
    'iosAppOnAndroid'
  ],
  emulator_error: [
    'simulatorNotResponding',
    'androidSdkMissing',
    'droppedFileMissing',
    'noFilesStorage',
    'mediaScanFailed'
  ]
}

const SLOT_PATTERN = /\{\{(\w+)\}\}/g

// One pass, so a device name containing "{{detail}}" stays verbatim.
export function emulatorFailureText(
  code: EmulatorFailureCode,
  params: EmulatorFailureParams = {}
): string {
  return EMULATOR_FAILURE_COPY[code].replace(SLOT_PATTERN, (slot, name: string) =>
    Object.hasOwn(params, name) ? params[name] : slot
  )
}

export function emulatorCodedMessage(
  code: EmulatorFailureCode,
  params?: EmulatorFailureParams
): EmulatorCodedMessage {
  return {
    message: emulatorFailureText(code, params),
    messageCode: code,
    ...(params ? { messageParams: params } : {})
  }
}

function matchTemplate(template: string, message: string): EmulatorFailureParams | null {
  const names: string[] = []
  const source = template
    .split(SLOT_PATTERN)
    .map((part, index) => {
      if (index % 2 === 0) {
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      }
      names.push(part)
      return '([\\s\\S]+)'
    })
    .join('')
  const match = new RegExp(`^${source}$`).exec(message)
  if (!match) {
    return null
  }
  return Object.fromEntries(names.map((name, index) => [name, match[index + 1]]))
}

/** Recovers the copy code of an EmulatorError from its operational code and English message. */
export function matchEmulatorErrorCopy(
  errorCode: unknown,
  message: string
): { code: EmulatorFailureCode; params: EmulatorFailureParams } | null {
  if (typeof errorCode !== 'string' || !Object.hasOwn(COPY_CODES_BY_ERROR_CODE, errorCode)) {
    return null
  }
  for (const code of COPY_CODES_BY_ERROR_CODE[errorCode]) {
    const params = matchTemplate(EMULATOR_FAILURE_COPY[code], message)
    if (params) {
      return { code, params }
    }
  }
  return null
}
