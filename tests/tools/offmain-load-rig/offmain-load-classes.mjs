// Which side of the off-main split a piece of main-process work lands on: runtime (moves to orcad), shell (stays), host, GC.
// The shell list is the plan's end state (§1.1): windows, menus, tray, dialogs, browser views, plugin views, notifications,
// power, updater, crash reporting. "host" is the rest of main that is neither: git, filesystem, usage scanners, integrations.

// First match wins; tested against a source path such as "src/main/runtime/terminal/x.ts".
export const SOURCE_RULES = [
  [
    'shell',
    /^src\/main\/(?:browser|browser-passwords|window|menu|tray|notifications|power|updater|crash-reporting|plugins|hang-watchdog|diagnostics|perf-notices|macos-permissions|speech|media|emulator|computer|custom-app-icon)\//
  ],
  [
    'shell',
    /^src\/main\/ipc\/(?:browser|plugins|dialogs|notifications|shell|crash-reporting|keyboard|emulator|computer-use-permissions|speech|feedback|ui|app|keybindings|onboarding|custom-app-icon)/
  ],
  [
    'shell',
    /^src\/main\/startup\/(?:main-window|gpu-recovery|linux-display|chromium-policy|open-routing|preview-protocol-handlers|plugin-startup|quit|process-failure)/
  ],
  [
    'runtime',
    /^src\/main\/(?:runtime|pty|daemon|native-chat|provider-relay|provider-process|providers|agent-hooks|agent-launch|agent-cli-update|orcad|backend|server|workspaces|project-groups|persistence|sqlite|automations|webhooks|bots|ports|workspace-hooks|session|terminal-config-import|text-generation|skills|mcp-servers|memory|notebook|editor|archive|artifacts|acp|remote-layout-snapshot|remote-policies|jsonl-rpc|utility-worker-host|worker-threads|worker-thread-child-process)\//
  ],
  // Agent providers: chat translators, journals, hook servers, launch.
  [
    'runtime',
    /^src\/main\/(?:claude|codex|amp|antigravity|auggie|cline|codebuddy|command-code|copilot|cursor|devin|droid|gemini|goose|grok|hermes|jcode|kilo|kimi|kiro|minimax|mimo|muse|omp|openclaude|opencode|opencode2|pi|qoder|qwen-code|zcode|managed-agent-cli)\//
  ],
  [
    'runtime',
    /^src\/main\/ipc\/(?:pty|runtime|native-chat|session|terminal-views|agent-hooks|agent-attachments|runtime-client|runtime-environments|runtime-transfers|worktrees|repos|hooks|automations|skills|profiles|mobile|workspace-space|workspace-cleanup|lazy-native-chat)/
  ],
  [
    'runtime',
    /^src\/main\/startup\/(?:pty-startup|runtime-startup|workspace-startup|serve-launch)/
  ],
  ['host', /^src\/main\//],
  // Shared code: the caller decides; a stack of only shared frames is runtime (contracts, terminal parsing, chat models).
  ['shared', /^src\/shared\//],
  ['runtime', /^node_modules\/@xterm\//],
  ['library', /^node_modules\//]
]

/** IPC channels whose handlers are runtime work today (desktop chat and terminals ride these). */
const RUNTIME_CHANNEL =
  /^(?:runtime:|pty:|agentSession|native-?[cC]hat|chat:|session:|terminal|worktrees?:|repos?:|automations:|orchestration|hooks:|agent)/

export function classOfSource(file) {
  for (const [klass, pattern] of SOURCE_RULES) {
    if (pattern.test(file)) {
      return klass
    }
  }
  return null
}

/** The class of work an entry-point span stands for, used when a sample's own stack names no Orca source. */
export function classOfSpan(span) {
  if (!span) {
    return null
  }
  const [kind, label] = span
  if (kind === 'ipc' || kind === 'invoke') {
    return RUNTIME_CHANNEL.test(label) ? 'runtime' : 'shell'
  }
  if (kind === 'sock') {
    if (/^child:(?:git|gh|rg|ps|lsof|security)/.test(label)) {
      return 'host'
    }
    return 'runtime'
  }
  return null
}

export function dirOfSource(file, depth = 3) {
  return file.split('/').slice(0, depth).join('/')
}
