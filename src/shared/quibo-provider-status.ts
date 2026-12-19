export type QuiboLocalModelState = 'ready' | 'no-model' | 'unreachable'

export type QuiboProviderStatus = {
  /** Model set in each CLI's own config; null means the CLI picks its default. */
  models: {
    claude: string | null
    codex: string | null
    cursor: string | null
    grok: string | null
  }
  qwen: { state: QuiboLocalModelState; model: string | null }
}
