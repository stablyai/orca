import { isPrintModeHeadlessOneShotCommand } from './print-mode-headless-command'

// `-p`/`--print` run one prompt and exit, and `--sse` alone does the same with SSE output (checked
// on 0.1.295); the shared matcher knows the print flags but not `--sse`.
export function isCodemHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  for (const token of tokens.slice(1)) {
    // `--` ends option parsing, so a prompt that reads like a flag stays a prompt.
    if (token === '--') {
      return false
    }
    if (token === '--sse') {
      return true
    }
  }
  return isPrintModeHeadlessOneShotCommand(tokens)
}
