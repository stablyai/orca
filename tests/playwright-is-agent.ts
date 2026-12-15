const AGENT_ENV_VARS = [
  'AI_AGENT',
  'CLAUDECODE',
  'CLAUDE_CODE',
  'REPL_ID',
  'GEMINI_CLI',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'OPENCODE',
  'AUGMENT_AGENT',
  'GOOSE_PROVIDER',
  'JUNIE_DATA',
  'JUNIE_SHIM_PATH',
  'COPILOT_AGENT',
  'COPILOT_CLI',
  'CURSOR_AGENT'
] as const

export function isAgentEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  if (AGENT_ENV_VARS.some((key) => Boolean(env[key]))) {
    return true
  }
  if (env.PATH && /\.pi[\\/]agent/.test(env.PATH)) {
    return true
  }
  if (env.EDITOR && /devin/.test(env.EDITOR)) {
    return true
  }
  if (!process.stdout?.isTTY && env.TERM_PROGRAM && /kiro/.test(env.TERM_PROGRAM)) {
    return true
  }
  return false
}
