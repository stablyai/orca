const warned = new Set<string>()
let warningSink = (message: string): void => console.warn(`[runtime-environments] ${message}`)

export function setEnvironmentStoreWarningSink(sink: (message: string) => void): void {
  warningSink = sink
}

/** Logs once per distinct message so per-round-trip reads do not flood the log. */
export function warnUnreadableEnvironmentState(message: string): void {
  if (warned.has(message)) {
    return
  }
  warned.add(message)
  warningSink(message)
}
