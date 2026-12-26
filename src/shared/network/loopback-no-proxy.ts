/** Orca's tool relay and key gateway listen on these; a child must reach them without a proxy. */
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1']

/**
 * `env` with loopback listed in both NO_PROXY spellings, so a child that honours HTTP(S)_PROXY still
 * sends its loopback calls straight to Orca.
 */
export function withLoopbackNoProxy<V extends string | undefined>(
  env: Readonly<Record<string, V>>
): Record<string, V | string> {
  const existing = [env.NO_PROXY, env.no_proxy]
    .flatMap((value) => (value ?? '').split(','))
    .map((entry) => entry.trim())
    .filter(Boolean)
  const noProxy = [...new Set([...existing, ...LOOPBACK_HOSTS])].join(',')
  return { ...env, NO_PROXY: noProxy, no_proxy: noProxy }
}
