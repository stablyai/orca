const PREFIX = 'codex-provider:'

// Plain text a shell passes to --model unchanged; the provider is escaped so the first slash ends it.
export function codexProviderModelId(provider: string, model: string): string {
  return `${PREFIX}${encodeURIComponent(provider)}/${model}`
}

export function isCodexProviderModelId(id: string): boolean {
  return id.startsWith(PREFIX)
}

export function parseCodexModelId(id: string): { model: string; provider?: string } {
  if (!isCodexProviderModelId(id)) {
    return { model: id }
  }
  const pair = id.slice(PREFIX.length)
  const slash = pair.indexOf('/')
  const model = slash > 0 ? pair.slice(slash + 1) : ''
  let provider = ''
  try {
    provider = slash > 0 ? decodeURIComponent(pair.slice(0, slash)) : ''
  } catch {
    // A broken escape names no provider.
  }
  // Only the spelling the catalog lists selects a provider.
  if (!provider.trim() || !model.trim() || codexProviderModelId(provider, model) !== id) {
    throw new Error('Invalid configured Codex model selection')
  }
  return { provider, model }
}
