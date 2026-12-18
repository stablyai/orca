/** DSH names a model by its JSON `[provider, model]` route, e.g. `["deepseek-official","deepseek-flash"]`. */
export function parseDshModelTuple(wireId: string): readonly [string, string] | null {
  if (!wireId.startsWith('[')) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(wireId)
    return Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string'
      ? [parsed[0], parsed[1]]
      : null
  } catch {
    return null
  }
}
