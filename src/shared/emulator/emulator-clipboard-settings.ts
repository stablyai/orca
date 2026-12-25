export type EmulatorClipboardSettings = {
  /** Text copied on an Android device shown in a pane is written to this computer's clipboard; absent means on. */
  mobileEmulatorAndroidClipboardSync?: boolean
  /** The same for an iOS simulator shown in a pane on this Mac; opt-in, so absent means off. */
  mobileEmulatorIosClipboardSync?: boolean
}
