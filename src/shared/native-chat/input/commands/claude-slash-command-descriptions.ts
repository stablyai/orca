type SlashCommandTranslator = (key: string, fallback: string) => string

type ClaudeDescriptionEntry = readonly [name: string, keySuffix: string, english: string]

// Match Claude Code built-in commands and bundled skills by name and exact English so custom or
// reworded commands pass through. Keys are source-defaulted (localization-surfaces.mjs), so
// English never ships in the boot catalog.
export const CLAUDE_SLASH_COMMAND_DESCRIPTION_ENTRIES: readonly ClaudeDescriptionEntry[] = [
  ['compact', 'claudeCompact', 'Free up context by summarizing the conversation so far'],
  [
    'clear',
    'claudeClear',
    'Start a new session with empty context; loops carry over, and the old one stays in /resume'
  ],
  ['goal', 'claudeGoal', 'Set a goal — keep working until the condition is met'],
  ['usage', 'claudeUsage', "Show session cost, plan usage, and what's contributing to your limits"],
  ['advisor', 'claudeAdvisor', 'Let Claude consult a stronger model at key moments'],
  ['context', 'claudeContext', 'Show current context usage'],
  [
    'reload-skills',
    'claudeReloadSkills',
    'Pick up skills added or changed on disk during this session'
  ],
  [
    'agents',
    'claudeAgents',
    '(removed) Ask Claude to create/manage subagents, or edit .claude/agents/'
  ],
  [
    'auto-mode-setup',
    'claudeAutoModeSetup',
    'Teach auto mode about your environment, plus optional rule tweaks'
  ],
  ['autocompact', 'claudeAutocompact', 'Set how full the context gets before auto-summarizing'],
  ['color', 'claudeColor', 'Set the prompt bar color for this session'],
  ['config', 'claudeConfig', 'Set a setting by key'],
  ['output-style', 'claudeOutputStyle', 'List output styles or switch to one'],
  ['effort', 'claudeEffort', "Set the model's effort level"],
  ['fast', 'claudeFast', 'Toggle fast mode (Opus 5.5)'],
  ['focus', 'claudeFocus', 'Toggle focus view: just your prompt, summary, and response'],
  [
    'heapdump',
    'claudeHeapdump',
    'Dump the JS heap to the Desktop; on Linux with no Desktop folder, the home directory'
  ],
  ['init', 'claudeInit', 'Initialize a new CLAUDE.md file with codebase documentation'],
  ['import', 'claudeImport', 'Import config from another AI coding agent'],
  ['model', 'claudeModel', 'Set the AI model for Claude Code'],
  [
    '__remote-workflow',
    'claudeRemoteWorkflow',
    'Run the workflow script delivered in this session environment (server-launched sessions only)'
  ],
  [
    'workflow-launch-exec',
    'claudeWorkflowLaunchExec',
    'Execute a server-launched workflow handoff (workflow_launch event sessions only)'
  ],
  [
    'reload-plugins',
    'claudeReloadPlugins',
    'Activate pending plugin changes in the current session'
  ],
  ['rename', 'claudeRename', 'Rename the current conversation'],
  [
    'ultrareview',
    'claudeUltrareview',
    'Start a cloud agent that finds and verifies bugs in your branch (~5-15 min, $5-$25 USD) · Runs in a cloud session. See https://code.claude.com/docs/en/claude-code-on-the-web'
  ],
  [
    'security-review',
    'claudeSecurityReview',
    'Complete a security review of the pending changes on the current branch'
  ],
  [
    'usage-credits',
    'claudeUsageCredits',
    'Configure usage credits or request them from your admin when you hit a limit'
  ],
  ['extra-usage', 'claudeExtraUsage', 'Renamed to /usage-credits'],
  ['insights', 'claudeInsights', 'Generate a report analyzing your Claude Code sessions'],
  ['recap', 'claudeRecap', 'Generate a one-line session recap now'],
  ['skill-doctor', 'claudeSkillDoctor', 'Show which loaded skills are unused and costing context'],
  [
    'list-agents',
    'claudeListAgents',
    'List subagents, teammates, and other Claude sessions you can message'
  ],
  [
    'team-onboarding',
    'claudeTeamOnboarding',
    'Help teammates ramp on Claude Code with a guide from your usage'
  ],
  [
    'batch',
    'claudeBatch',
    'Research and plan a large-scale change, then execute it in parallel across 5–30 isolated worktree agents that each open a PR.'
  ],
  ['debug', 'claudeDebug', 'Enable debug logging for this session and help diagnose issues'],
  [
    'deep-research',
    'claudeDeepResearch',
    'Deep research harness — fan-out web searches, fetch sources, adversarially verify claims, synthesize a cited report. (dynamic workflow)'
  ],
  [
    'eval-builder',
    'claudeEvalBuilder',
    "Test and tune code review, or a Claude Approvals classifier, on this repo's past. Use when the user asks how well either works on their code, or asks about its eval set, run, or result."
  ],
  [
    'fewer-permission-prompts',
    'claudeFewerPermissionPrompts',
    'Scan your transcripts for common read-only Bash and MCP tool calls, then add a prioritized allowlist to project .claude/settings.json to reduce permission prompts.'
  ],
  [
    'loop',
    'claudeLoop',
    'Run a prompt or slash command on a recurring interval (e.g. /loop 5m /foo). Omit the interval to let the model self-pace.'
  ],
  [
    'schedule',
    'claudeSchedule',
    'Create, update, list, or run cloud scheduled tasks (formerly "routines"): each starts a cloud agent on a cron schedule or once at a set time.'
  ],
  [
    'simplify',
    'claudeSimplify',
    'Review the changed code for reuse, simplification, efficiency, and altitude cleanups, then apply the fixes. Quality only — it does not hunt for bugs; use /code-review for that.'
  ]
]

const DESCRIPTIONS_BY_NAME = new Map<string, Map<string, string>>()
for (const [name, keySuffix, english] of CLAUDE_SLASH_COMMAND_DESCRIPTION_ENTRIES) {
  let byEnglish = DESCRIPTIONS_BY_NAME.get(name)
  if (!byEnglish) {
    byEnglish = new Map()
    DESCRIPTIONS_BY_NAME.set(name, byEnglish)
  }
  byEnglish.set(english, keySuffix)
}

export function localizeClaudeSlashCommandDescription(
  name: string,
  description: string | undefined,
  t: SlashCommandTranslator
): string | undefined {
  if (!description) {
    return undefined
  }
  const keySuffix = DESCRIPTIONS_BY_NAME.get(name)?.get(description)
  return keySuffix
    ? t(`components.native-chat.slashCommandDescriptions.${keySuffix}`, description)
    : undefined
}
