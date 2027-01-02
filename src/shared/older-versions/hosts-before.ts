import { hasRuntimeRpcErrorCode } from '../remote-runtime/rpc/runtime-rpc-error-code'

/** Releases that brought an RPC method we have a fallback for. Delete one once older hosts are refused; the type checker then lists its fallbacks. */
export const HOSTS_BEFORE = {
  v1_4_68: 'v1.4.68',
  v1_4_151: 'v1.4.151',
  v1_4_153: 'v1.4.153',
  v1_4_199: 'v1.4.199',
  v1_4_204: 'v1.4.204',
  v1_4_206: 'v1.4.206',
  v1_4_210: 'v1.4.210',
  v1_4_214: 'v1.4.214',
  v1_4_219: 'v1.4.219',
  v1_4_220: 'v1.4.220',
  v1_4_223: 'v1.4.223',
  v1_4_224: 'v1.4.224',
  v1_4_228: 'v1.4.228',
  v1_4_231: 'v1.4.231',
  v1_4_236: 'v1.4.236',
  v1_4_238: 'v1.4.238',
  v1_4_241: 'v1.4.241',
  v1_4_242: 'v1.4.242',
  v1_4_244: 'v1.4.244',
  v1_4_245: 'v1.4.245',
  v1_4_246: 'v1.4.246',
  v1_4_248: 'v1.4.248',
  v1_4_251: 'v1.4.251',
  v1_4_252: 'v1.4.252',
  v1_4_254: 'v1.4.254',
  v1_4_258: 'v1.4.258',
  v1_4_259: 'v1.4.259',
  v1_4_262: 'v1.4.262',
  v1_4_263: 'v1.4.263',
  v1_4_265: 'v1.4.265',
  v1_4_268: 'v1.4.268',
  v1_4_272: 'v1.4.272',
  v1_4_277: 'v1.4.277',
  v1_4_278: 'v1.4.278',
  v1_4_280: 'v1.4.280',
  v1_4_282: 'v1.4.282',
  v1_4_285: 'v1.4.285',
  v1_4_287: 'v1.4.287',
  v1_4_288: 'v1.4.288',
  v1_4_289: 'v1.4.289',
  v1_4_291: 'v1.4.291',
  v1_4_292: 'v1.4.292',
  v1_4_297: 'v1.4.297',
  v1_4_299: 'v1.4.299',
  v1_4_307: 'v1.4.307',
  v1_4_310: 'v1.4.310',
  v1_4_313: 'v1.4.313',
  v1_4_314: 'v1.4.314',
  v1_4_315: 'v1.4.315',
  v1_4_321: 'v1.4.321',
  v1_4_323: 'v1.4.323',
  v1_4_327: 'v1.4.327',
  v1_4_328: 'v1.4.328',
  v1_4_330: 'v1.4.330',
  v1_4_331: 'v1.4.331'
} as const

export type HostsBefore = (typeof HOSTS_BEFORE)[keyof typeof HOSTS_BEFORE]

/** Whether a host refused a call because it does not know the method, whichever it is. */
export function isMethodUnknown(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'method_not_found'
  )
}

/** Whether a host refused a call because it is older than `_before`, the first release with the method (the newest one, for several methods). */
export function isMethodMissing(error: unknown, _before: HostsBefore): boolean {
  return isMethodUnknown(error)
}

const UNSERVED_RELAY_METHOD =
  /^Method '[^']+' is not served by this computer, so it is not relayed$/

/** Whether the computer that passes calls on to its WSL host is too old to know the method. Its other `forbidden` refusals are about rights. */
export function isMethodUnknownToRelay(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'forbidden' &&
    'message' in error &&
    typeof error.message === 'string' &&
    UNSERVED_RELAY_METHOD.test(error.message)
  )
}

/** Whether a host refuses to serve a call, old or not. A denied teammate, or a server relaying another's refusal, sends the code only as the message. */
export function isRefusedByHost(error: unknown): boolean {
  return hasRuntimeRpcErrorCode(error, 'method_not_found')
}
