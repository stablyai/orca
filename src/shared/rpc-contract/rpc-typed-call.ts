import type { RpcMethodName } from './rpc-params-catalog.generated'
import type { RpcResultByMethod } from './rpc-result-by-method'
import type { RpcSendParams } from './rpc-send-params'

/** `orchestration.send` and `taskUpdate` have a reply here, but their params are checked in src/main. */
export type TypedReplyMethod = Extract<keyof RpcResultByMethod, RpcMethodName>

/** Params, which may be left out only when they can be undefined, then the caller's own arguments. */
export type ParamsThen<Params, Tail extends unknown[] = []> = undefined extends Params
  ? [params?: Params, ...tail: Tail]
  : [params: Params, ...tail: Tail]

/** What follows the method name: params, optional when its schema lets them be, then options. */
export type TypedCallRest<Method extends TypedReplyMethod, Options> = ParamsThen<
  RpcSendParams<Method>,
  [options?: Options]
>

/** Without an explicit result type, a method in RpcResultByMethod must use the typed overload. */
export type UntypedReplyMethod<Method extends AnyMethod, AnyMethod extends string> = [
  AnyMethod
] extends [Method]
  ? AnyMethod
  : Method extends TypedReplyMethod
    ? `params do not match the schema of ${Method}` // Shown in the error, which names only this overload.
    : Method
