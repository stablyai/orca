export const SETUP_SCRIPT_PROMPT_DISMISSAL_PREFIX = 'generation-v1:'

export function withSetupScriptPromptDismissals(
  saved: string[] | undefined,
  additions: readonly string[]
): string[] {
  const current = Array.isArray(saved) ? saved : []
  const next = new Set(current)
  const previousSize = next.size
  for (const key of additions) {
    next.add(key)
  }
  return next.size === previousSize ? current : [...next]
}
