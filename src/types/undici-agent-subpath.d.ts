declare module 'undici/lib/dispatcher/agent.js' {
  import type { Agent } from 'undici'
  const AgentCtor: typeof Agent
  export default AgentCtor
}

declare module 'undici/lib/core/connect.js' {
  import type { buildConnector } from 'undici'
  const build: typeof buildConnector
  export default build
}
