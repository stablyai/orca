import { ORCA_SESSION_ADDRESS_PREFIX } from '../../agent-session/identity/orca-session-address-prefix'
import { isTerminalHandle } from '../../terminal/terminal-handle-prefix'

const TERMINAL_PREFIX = 'terminal:'
const HANDLE_BODY = /^[A-Za-z0-9_-]+$/

/** The `--terminal <handle>` value if `ref` matches a terminal handle (`term_…`, `terminal:…`) or
 *  an agent session id (`orca_session_id:…`); null otherwise. */
export function terminalWorkerTargetOfRef(ref: string): string | null {
  const value = ref.trim()
  if (value.startsWith(TERMINAL_PREFIX)) {
    const body = value.slice(TERMINAL_PREFIX.length)
    return body && HANDLE_BODY.test(body) ? body : null
  }
  if (value.startsWith(ORCA_SESSION_ADDRESS_PREFIX)) {
    const body = value.slice(ORCA_SESSION_ADDRESS_PREFIX.length)
    return body && HANDLE_BODY.test(body) ? value : null
  }
  if (isTerminalHandle(value)) {
    const sep = value.indexOf('_')
    const body = sep !== -1 ? value.slice(sep + 1) : ''
    return body && HANDLE_BODY.test(body) ? value : null
  }
  return null
}

export function terminalWorkerStartCommand(handle: string, item: number | string = '<n>'): string {
  return `orca orchestration worker-start --terminal ${handle} --item ${item} --spec '...'`
}

export function terminalItemLinkRefusal(handle: string, item: number | string = '<n>'): string {
  return `Can't link a terminal or agent session to an item; hand the task to that running agent with \`${terminalWorkerStartCommand(handle, item)}\`.`
}
