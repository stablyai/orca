import type { AgentSessionMutationResult } from '../../agent-session/agent-session-wire'
import type { RpcResultByMethod } from '../rpc-result-by-method'
import type { RpcSendParams } from '../rpc-send-params'
import type { TypedReplyMethod } from '../rpc-typed-call'

/** The methods that take a mutation envelope and answer with its receipt. */
export type StructuredAgentSessionWriteMethod = {
  [
    Method in TypedReplyMethod
  ]: RpcResultByMethod[Method] extends AgentSessionMutationResult<unknown> ? Method : never
}[TypedReplyMethod]

export type StructuredAgentSessionWriteValue<Method extends StructuredAgentSessionWriteMethod> =
  Extract<RpcResultByMethod[Method], { ok: true }>['value']

/** The method's own params; its sender adds the envelope. */
export type StructuredAgentSessionWriteFields<Method extends StructuredAgentSessionWriteMethod> =
  Omit<RpcSendParams<Method>, 'envelope'>
