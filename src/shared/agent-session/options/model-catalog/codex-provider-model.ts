const PREFIX = 'codex-provider:'

export function codexProviderModelId(provider: string, model: string): string {
  return `${PREFIX}${JSON.stringify([provider, model])}`
}

export function isCodexProviderModelId(id: string): boolean {
  return id.startsWith(PREFIX)
}

export function parseCodexModelId(id: string): { model: string; provider?: string } {
  if (!isCodexProviderModelId(id)) {
    return { model: id }
  }
  let pair: unknown
  try {
    pair = JSON.parse(id.slice(PREFIX.length))
  } catch {
    throw new Error('Invalid configured Codex model selection')
  }
  if (
    !Array.isArray(pair) ||
    pair.length !== 2 ||
    typeof pair[0] !== 'string' ||
    typeof pair[1] !== 'string' ||
    !pair[0].trim() ||
    !pair[1].trim()
  ) {
    throw new Error('Invalid configured Codex model selection')
  }
  return { provider: pair[0], model: pair[1] }
}

/** Why a typed `--model` cannot name a configured model; `undefined` when it can. */
export function codexModelIdRefusal(id: string): string | undefined {
  try {
    parseCodexModelId(id)
    return undefined
  } catch {
    return 'Agent codex needs a configured model id as `orca agent models --agent codex` lists it. Quote it so the shell keeps its double quotes.'
  }
}
