import { isReservedDraftTabId } from '../../native-chat/input/drafts/draft-namespace'
import { isWebTerminalSurfaceTabId, toHostSessionTabId } from '../terminal-surface-id'

export function isValidTerminalTabId(value: string): boolean {
  return value.length > 0 && !value.includes(':')
}

export function isValidHostTerminalTabId(value: string): boolean {
  return (
    isValidTerminalTabId(value) && !isWebTerminalSurfaceTabId(value) && !isReservedDraftTabId(value)
  )
}
export function isValidMirroredHostTerminalTabId(value: string): boolean {
  return isWebTerminalSurfaceTabId(value) && isValidHostTerminalTabId(toHostSessionTabId(value))
}
