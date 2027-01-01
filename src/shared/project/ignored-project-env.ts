// Read by the agent alone; a project's Windows path in one is dropped on POSIX hosts.
export const AGENT_OWN_FOLDER_ENV = [
  'CLAUDE_CONFIG_DIR',
  'CODEBUDDY_CONFIG_DIR',
  'CODEX_HOME',
  'CLINE_DATA_DIR',
  'CLINE_DIR',
  'CLINE_SESSION_DATA_DIR',
  'COPILOT_HOME',
  'DEVIN_HOME',
  'DSH_HOME',
  'FACTORY_HOME_OVERRIDE',
  'GROK_HOME',
  'HERMES_HOME',
  'JCODE_HOME',
  'KIMI_CODE_HOME',
  'KIRO_HOME',
  'OMP_CODING_AGENT_DIR',
  'OMP_PROFILE',
  'OPENCLAW_STATE_DIR',
  'OPENCODE_DB',
  'PI_CODING_AGENT_DIR',
  'PI_CONFIG_DIR',
  'PI_PROFILE',
  'PRIME_AGENT_CODING_AGENT_DIR',
  'PRIME_AGENT_CODING_AGENT_SESSION_DIR',
  'PRIME_AGENT_SESSION_DIR',
  'QODER_CLI_HOME',
  'QODER_CONFIG_DIR',
  // Vibe relocates its home; the scanner resolves its session root from VIBE_HOME.
  'VIBE_HOME',
  'ZCODE_SESSION_DB',
  'ZCODE_SESSION_DB_PATH',
  'ZCODE_STORAGE_DIR'
] as const

// Projects share one config across hosts, and Codex refuses to start on a missing CODEX_HOME.
const UNUSABLE_WITH_WINDOWS_PATH = new Set<string>([
  ...AGENT_OWN_FOLDER_ENV,
  'CODEX_SQLITE_HOME',
  'MIMOCODE_HOME',
  'OPENCODE_CONFIG_DIR',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR'
])

/** Whether a host on this platform leaves the project variable out. */
export const isProjectEnvIgnored = (
  name: string,
  value: string,
  platform: NodeJS.Platform
): boolean =>
  platform !== 'win32' &&
  UNUSABLE_WITH_WINDOWS_PATH.has(name) &&
  // Only `C:\x`, `C:/x` and `\\server\x`: a value starting with slashes is an ordinary POSIX path.
  /^(?:[a-z]:[\\/]|\\\\)/i.test(value)
