const RESERVED_NAMES = new Set([
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'TERM',
  'PWD',
  'OLDPWD',
  'TMPDIR',
  'NODE_OPTIONS',
  'NODE_PATH',
  'IFS',
  'ENV',
  'BASH_ENV',
  'PROMPT_COMMAND',
  'ZDOTDIR',
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_EXTERNAL_DIFF',
  'GIT_TEMPLATE_DIR',
  'GIT_EXEC_PATH',
  'SSH_ASKPASS',
  'PYTHONPATH',
  'RUBYOPT',
  'PERL5OPT',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'ANTHROPIC_BASE_URL',
  'OPENAI_BASE_URL'
])

const RESERVED_PREFIXES = [
  'ORCA_',
  'LD_',
  'DYLD_',
  'ELECTRON_',
  'NPM_CONFIG_',
  'GIT_CONFIG_KEY_',
  'GIT_CONFIG_VALUE_'
]

/** Whether a project's variable or secret reaches its terminals and agents. The other names could redirect
 *  a shell, a runtime or an agent's credentials, so Orca drops them. */
export function isAllowedProjectEnvName(name: string): boolean {
  const upper = name.trim().toUpperCase()
  if (!upper || RESERVED_NAMES.has(upper)) {
    return false
  }
  return !RESERVED_PREFIXES.some((prefix) => upper.startsWith(prefix))
}
