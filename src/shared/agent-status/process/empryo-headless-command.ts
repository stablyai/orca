// Subcommands from https://empryo.com/docs/reference/cli; a bare prompt equal to one of them would run it.
export const EMPRYO_SUBCOMMANDS: readonly string[] = [
  'acp',
  'addon',
  'addons',
  'bot',
  'cua',
  'doctor',
  'lsp',
  'phone',
  'presets',
  'soulstack',
  'update',
  'upgrade'
]

// Empryo runs one-shot with `--headless`; that process never hosts the interactive TUI.
export function isEmpryoHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  return tokens.slice(1).some((token) => token === '--headless' || token.startsWith('--headless='))
}
