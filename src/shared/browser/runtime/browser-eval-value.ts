/** Preserve the value CDP evaluated; only a missing value falls back to its description. */
export function browserEvalValue(result: { value?: unknown; description?: string }): unknown {
  return result.value !== undefined ? result.value : (result.description ?? '')
}
