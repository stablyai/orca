declare const __ORCA_BUN_AOT__: boolean | undefined

/**
 * Sends an IPC message to the parent process.
 * In Bun AOT builds, detaching `process.send` avoids escaping `process` into `--trim` analysis.
 */
export function sendProcessIpcMessage(
  message: unknown,
  callback?: (error: Error | null) => void
): boolean {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    const send = process.send
    if (typeof send !== 'function') {
      return false
    }
    return callback ? send(message, callback) : send(message)
  }
  if (typeof process.send !== 'function') {
    return false
  }
  return callback ? process.send(message, callback) : process.send(message)
}

/**
 * Disconnects the IPC channel to the parent process.
 * In Bun AOT builds, detaching `process.disconnect` avoids escaping `process` into `--trim` analysis.
 */
export function disconnectProcessIpc(): void {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    const disconnect = process.disconnect
    if (typeof disconnect === 'function') {
      disconnect()
    }
    return
  }
  if (typeof process.disconnect === 'function') {
    process.disconnect()
  }
}
