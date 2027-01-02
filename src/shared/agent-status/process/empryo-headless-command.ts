// Words `empryo` dispatches as subcommands when they are the whole first argument.
export const EMPRYO_SUBCOMMANDS: readonly string[] = [
  'acp',
  'addon',
  'addons',
  'bot',
  'cells',
  'cua',
  'doctor',
  'engine',
  'lsp',
  'mcp',
  'phone',
  'presets',
  'soulstack',
  'uninstall',
  'update',
  'upgrade'
]

// Empryo runs one-shot with `--headless`; that process never hosts the interactive TUI.
export function isEmpryoHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  return tokens.slice(1).some((token) => token === '--headless' || token.startsWith('--headless='))
}
