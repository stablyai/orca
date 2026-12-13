function isJsonPayload(payload: string, truncated: boolean): boolean {
  if (truncated) {
    return /^\s*[[{]/.test(payload)
  }
  try {
    JSON.parse(payload)
    return true
  } catch {
    return false
  }
}

/** A mail payload as a fenced block, or null when it is not shown. */
export function mailPayloadDisplayText(
  payload: string,
  showJson: boolean,
  truncated: boolean
): string | null {
  if (!showJson && isJsonPayload(payload, truncated)) {
    return null
  }
  let length = 3
  for (const match of payload.matchAll(/`+/g)) {
    length = Math.max(length, match[0].length + 1)
  }
  const fence = '`'.repeat(length)
  return `${fence}\n${payload}\n${fence}`
}
