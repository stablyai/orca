export const WSL_SLOW_START_CHANNEL = 'wsl:slowStart'

export type WslSlowStartNotice = { paneKey: string; waiting: boolean }

export const WORKSPACE_SLEPT_BEFORE_START =
  'The workspace was put to sleep before this terminal started.'
const WAITED_FOR_WSL = 'WSL took too long to answer.'

export function afterWslWait(message: string): string {
  return message.includes(WORKSPACE_SLEPT_BEFORE_START) ? message : `${message}. ${WAITED_FOR_WSL}`
}

/** A start that waited for WSL and failed: trying it again unasked would wait, or wake, once more. */
export function isAfterWslWait(message: string): boolean {
  return message.includes(WAITED_FOR_WSL) || message.includes(WORKSPACE_SLEPT_BEFORE_START)
}
