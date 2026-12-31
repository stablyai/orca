/** An https origin written exactly as the URL parser prints it: no path, credentials, default port or upper case. */
export function isCanonicalHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value
  } catch {
    return false
  }
}
