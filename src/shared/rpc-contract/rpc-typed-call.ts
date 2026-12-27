import type { RpcResultByMethod } from './rpc-result-by-method'
import type { RpcSendParams } from './rpc-send-params'

export type TypedReplyMethod = keyof RpcResultByMethod

/** What follows the method name: params, optional when its schema lets them be, then options. */
export type TypedCallRest<Method extends TypedReplyMethod, Options> =
  undefined extends RpcSendParams<Method>
    ? [params?: RpcSendParams<Method>, options?: Options]
    : [params: RpcSendParams<Method>, options?: Options]

/** Without an explicit result type, a method in RpcResultByMethod must use the typed overload. */
export type UntypedReplyMethod<Method extends AnyMethod, AnyMethod extends string> = [
  AnyMethod
] extends [Method]
  ? AnyMethod
  : Method extends TypedReplyMethod
    ? `params do not match the schema of ${Method}` // Shown in the error, which names only this overload.
    : Method
