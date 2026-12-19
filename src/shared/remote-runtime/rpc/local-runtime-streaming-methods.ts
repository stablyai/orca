// The owner's local socket streams only these, so `orca terminal attach` and `orca chat attach` work without pairing.
export const LOCAL_RUNTIME_STREAMING_METHODS: ReadonlySet<string> = new Set([
  'terminal.subscribe',
  'agentSession.subscribe'
])
