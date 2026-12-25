import type { LinearRpcResults } from './linear/linear-rpc-results'

/**
 * What this version's host answers, checked against its handlers in rpc-result-type-parity.ts.
 * Nothing parses a reply, so an older host may still answer an older shape.
 */
export type RpcResultByMethod = LinearRpcResults
