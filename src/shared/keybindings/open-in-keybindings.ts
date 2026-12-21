import type { OpenInKeybindingActionId } from './types'

const OPEN_IN_ACTION_PREFIX = 'openIn:'
const OPEN_IN_APPLICATION_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,127})$/

export function openInKeybindingActionId(applicationId: string): OpenInKeybindingActionId | null {
  return OPEN_IN_APPLICATION_ID_PATTERN.test(applicationId)
    ? `${OPEN_IN_ACTION_PREFIX}${applicationId}`
    : null
}

export function isOpenInKeybindingActionId(value: string): value is OpenInKeybindingActionId {
  return (
    value.startsWith(OPEN_IN_ACTION_PREFIX) &&
    OPEN_IN_APPLICATION_ID_PATTERN.test(value.slice(OPEN_IN_ACTION_PREFIX.length))
  )
}
