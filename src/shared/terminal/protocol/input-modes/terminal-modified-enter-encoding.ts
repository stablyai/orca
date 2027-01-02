type ModifiedEnterModifier = 2 | 3 | 4 | 5 | 6 | 7 | 8
type CompoundModifiedEnterModifier = 4 | 6 | 7 | 8

export const TERMINAL_KITTY_SHIFT_ENTER_INPUT = '\x1b[13;2u'
export const TERMINAL_KITTY_ALT_ENTER_INPUT = '\x1b[13;3u'
export const TERMINAL_CSI_U_CTRL_ENTER_INPUT = '\x1b[13;5u'
export const TERMINAL_CSI_U_CTRL_M_INPUT = '\x1b[109;5u'

/** Ctrl+Backspace deletes the previous word, like readline's Ctrl+W. */
export const TERMINAL_CTRL_BACKSPACE_INPUT = '\x17'

/** Windows cmd.exe echoes \x17 as ^W and treats \x08 (ConPTY Ctrl+VK_BACK) as backward-delete-word (#40325). */
export const TERMINAL_WINDOWS_CMD_CTRL_BACKSPACE_INPUT = '\x08'

export function encodeKittyModifiedEnter(modifier: number): string {
  return `\x1b[13;${modifier}u`
}

export function parseCompoundModifiedEnterModifier(
  bytes: string
): CompoundModifiedEnterModifier | null {
  if (bytes.length !== 7 || !bytes.startsWith('\x1b[13;') || !bytes.endsWith('u')) {
    return null
  }
  switch (bytes[5]) {
    case '4':
      return 4
    case '6':
      return 6
    case '7':
      return 7
    case '8':
      return 8
    default:
      return null
  }
}

export function isEncodedModifiedEnter(bytes: string): boolean {
  if (bytes.length === 7 && bytes.startsWith('\x1b[13;') && bytes.endsWith('u')) {
    const code = bytes.charCodeAt(5)
    return code >= 50 && code <= 56
  }
  if (bytes.length === 10 && bytes.startsWith('\x1b[27;') && bytes.endsWith(';13~')) {
    const code = bytes.charCodeAt(5)
    return code >= 50 && code <= 56
  }
  return false
}

/** ESC CR depends on Pi’s private Kitty-query result, which panes cannot observe. Armed modifyOtherKeys uses CSI 27;mod;13~ consistently in either state (STA-7701). */
export function encodeModifyOtherKeysEnter(
  modifyOtherKeys: number,
  modifier: ModifiedEnterModifier
): string | null {
  return modifyOtherKeys > 0 ? `\x1b[27;${modifier};13~` : null
}

export function encodeTerminalShiftEnter({
  canSendCsiU,
  modifyOtherKeys
}: {
  canSendCsiU: boolean
  modifyOtherKeys: number
}): string {
  if (canSendCsiU) {
    return TERMINAL_KITTY_SHIFT_ENTER_INPUT
  }
  return encodeModifyOtherKeysEnter(modifyOtherKeys, 2) ?? '\x1b\r'
}

/** Un-negotiated ConPTY types CSI-u literally, so those panes keep CR (#12329). */
export function encodeTerminalCtrlEnter(canSendCsiU: boolean): string {
  return canSendCsiU ? TERMINAL_CSI_U_CTRL_ENTER_INPUT : '\r'
}
