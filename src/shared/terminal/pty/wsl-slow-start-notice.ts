export const WSL_SLOW_START_CHANNEL = 'wsl:slowStart'

export type WslSlowStartNotice = { paneKey: string; waiting: boolean }

export const WORKSPACE_SLEPT_BEFORE_START =
  'The workspace was put to sleep before this terminal started.'
export const WORKSPACE_GONE_BEFORE_START =
  'The workspace was archived or removed before this terminal started.'
const WAITED_FOR_WSL = 'WSL took too long to answer.'

export function afterWslWait(message: string): string {
  return isAfterWslWait(message) ? message : `${message}. ${WAITED_FOR_WSL}`
}

/** A start that waited for WSL and failed: trying it again unasked would wait, or wake, once more. */
export function isAfterWslWait(message: string): boolean {
  return [WAITED_FOR_WSL, WORKSPACE_SLEPT_BEFORE_START, WORKSPACE_GONE_BEFORE_START].some(
    (ending) => message.includes(ending)
  )
}
