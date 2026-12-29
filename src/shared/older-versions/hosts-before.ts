/** Releases that brought an RPC method we have a fallback for. Delete one once older hosts are refused; the type checker then lists its fallbacks. */
export const HOSTS_BEFORE = {
  v1_4_5: 'v1.4.5',
  v1_4_61: 'v1.4.61',
  v1_4_68: 'v1.4.68',
  v1_4_82: 'v1.4.82',
  v1_4_153: 'v1.4.153',
  v1_4_187: 'v1.4.187',
  v1_4_195: 'v1.4.195',
  v1_4_197: 'v1.4.197',
  v1_4_199: 'v1.4.199',
  v1_4_223: 'v1.4.223',
  v1_4_224: 'v1.4.224',
  v1_4_228: 'v1.4.228',
  v1_4_236: 'v1.4.236',
  v1_4_241: 'v1.4.241',
  v1_4_252: 'v1.4.252',
  v1_4_259: 'v1.4.259',
  v1_4_262: 'v1.4.262',
  v1_4_268: 'v1.4.268',
  v1_4_287: 'v1.4.287',
  v1_4_288: 'v1.4.288',
  v1_4_307: 'v1.4.307',
  v1_4_313: 'v1.4.313',
  v1_4_321: 'v1.4.321',
  v1_4_327: 'v1.4.327'
} as const

export type HostsBefore = (typeof HOSTS_BEFORE)[keyof typeof HOSTS_BEFORE]

/** Whether a host refused a call because it is older than `_before`, the first release with the method (the newest one, for several methods). */
export function isMethodMissing(error: unknown, _before: HostsBefore): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'method_not_found'
  )
}
