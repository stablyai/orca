import { stripUnsafeDisplayCharacters } from '../../../text/display-text-safety'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import type { SlashCommandSuggestion } from './native-chat-slash-commands'

type SlashCommandTranslator = (key: string, fallback: string) => string

type DescriptionResolver = (t: SlashCommandTranslator) => string

type AntigravitySlashCommandDescriptionCopy = Record<string, Record<string, DescriptionResolver>>

type AntigravityBuiltinSkillEntry = readonly [
  name: string,
  english: string,
  resolve: DescriptionResolver
]

// Matches the 240-code-unit sanitizer in native-chat-picker-items.ts.
const PICKER_DESCRIPTION_MAX_CODE_UNITS = 240

// Match agy ACP built-ins by name and exact English so custom or reworded commands pass through.
const ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS: AntigravitySlashCommandDescriptionCopy = {
  goal: {
    'Run until the specified goal is completely finished.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityGoal',
        'Run until the specified goal is completely finished.'
      )
  },
  compact: {
    'Compact the conversation now (summarize history to free up the context window).': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityCompact',
        'Compact the conversation now (summarize history to free up the context window).'
      )
  },
  schedule: {
    'Run an instruction on a recurring schedule or as a one-time timer.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravitySchedule',
        'Run an instruction on a recurring schedule or as a one-time timer.'
      )
  },
  browser: {
    'Invoke a browser agent for web tasks.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityBrowser',
        'Invoke a browser agent for web tasks.'
      )
  },
  plan: {
    'Plan carefully before executing a task.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityPlan',
        'Plan carefully before executing a task.'
      )
  },
  'grill-me': {
    'Interview me to align on a plan.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityGrillMe',
        'Interview me to align on a plan.'
      )
  },
  teamwork: {
    'Invoke a team of agents to autonomously tackle large projects.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityTeamwork',
        'Invoke a team of agents to autonomously tackle large projects.'
      )
  },
  learn: {
    'Reflect on recent successes or corrections to capture reusable skills or rules.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityLearn',
        'Reflect on recent successes or corrections to capture reusable skills or rules.'
      )
  },
  boost: {
    'Invoke the Boost multi-agent orchestrator for complex tasks.': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityBoost',
        'Invoke the Boost multi-agent orchestrator for complex tasks.'
      )
  },
  usage: {
    'Show session token usage and account quota': (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityUsage',
        'Show session token usage and account quota'
      )
  }
}

// Built-in agy skills and preview commands reported via ACP available_commands_update;
// kept out of ANTIGRAVITY_FALLBACK_SLASH_COMMANDS so older agy CLIs do not offer unsupported rows.
const ANTIGRAVITY_BUILTIN_SKILL_ENTRIES: readonly AntigravityBuiltinSkillEntry[] = [
  [
    'agy-customizations',
    'Comprehensive guide and reference for the Antigravity Customization System. Use to explain how customizations work, their loading priority, discovery mechanisms, and to guide the creation of skills, rules, plugins, hooks, and MCP servers.',
    (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityCustomizations',
        'Comprehensive guide and reference for the Antigravity Customization System. Use to explain how customizations work, their loading priority, discovery mechanisms, and to guide the creation of skills, rules, plugins, hooks, and MCP servers.'
      )
  ],
  [
    'antigravity-guide',
    'Guide and live docs workflow for Google Antigravity (AGY, `agy` CLI, App, IDE, extensions, Python SDK). Activate for questions on Antigravity features, models, sign-in, plans, Google Workspace, Gemini for business (Team Standard and Team Premium), pay-as-you-go (PAYG), pricing, billing, quotas, AI credits, upgrades, releases, or customizations—including short names ("Neon", "Helium", "Carbon", "Hydrogen", "Argon", "Orchestrator") when asking about models or plans, not unrelated products like Neon Postgres.',
    (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityGuide',
        'Guide and live docs workflow for Google Antigravity (AGY, `agy` CLI, App, IDE, extensions, Python SDK). Activate for questions on Antigravity features, models, sign-in, plans, Google Workspace, Gemini for business (Team Standard and Team Premium), pay-as-you-go (PAYG), pricing, billing, quotas, AI credits, upgrades, releases, or customizations—including short names ("Neon", "Helium", "Carbon", "Hydrogen", "Argon", "Orchestrator") when asking about models or plans, not unrelated products like Neon Postgres.'
      )
  ],
  [
    'run-workflow',
    "How to write and run a dynamic workflow script with the `run_workflow` tool: a Python script that orchestrates many agents with `agent`, `parallel`, `pipeline`, and `phase`. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows).",
    (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravityRunWorkflow',
        "How to write and run a dynamic workflow script with the `run_workflow` tool: a Python script that orchestrates many agents with `agent`, `parallel`, `pipeline`, and `phase`. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows)."
      )
  ],
  [
    'swarm',
    "(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task, each in its own conversation, collaborating through a shared message board. Use when the work splits into pieces that can be done at the same time, or when a second pair of eyes should check the first pair's work.",
    (t) =>
      t(
        'components.native-chat.slashCommandDescriptions.antigravitySwarm',
        "(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task, each in its own conversation, collaborating through a shared message board. Use when the work splits into pieces that can be done at the same time, or when a second pair of eyes should check the first pair's work."
      )
  ]
]

const EXACT_DESCRIPTIONS = new Map<string, Map<string, DescriptionResolver>>()
const TRUNCATED_DESCRIPTIONS = new Map<string, Map<string, DescriptionResolver>>()

function getOrCreateMap(
  parent: Map<string, Map<string, DescriptionResolver>>,
  key: string
): Map<string, DescriptionResolver> {
  let child = parent.get(key)
  if (!child) {
    child = new Map()
    parent.set(key, child)
  }
  return child
}

function registerDescription(name: string, english: string, resolve: DescriptionResolver): void {
  getOrCreateMap(EXACT_DESCRIPTIONS, name).set(english, resolve)
  const truncated = sliceAtCodeUnitLimit(
    stripUnsafeDisplayCharacters(english),
    PICKER_DESCRIPTION_MAX_CODE_UNITS
  )
  if (truncated !== english) {
    getOrCreateMap(TRUNCATED_DESCRIPTIONS, name).set(truncated, resolve)
  }
}

for (const [name, entries] of Object.entries(ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS)) {
  for (const [english, resolve] of Object.entries(entries)) {
    registerDescription(name, english, resolve)
  }
}

for (const [name, english, resolve] of ANTIGRAVITY_BUILTIN_SKILL_ENTRIES) {
  registerDescription(name, english, resolve)
}

export function localizeAntigravitySlashCommandDescription(
  name: string,
  description: string | undefined,
  t: SlashCommandTranslator
): string | undefined {
  if (!description) {
    return undefined
  }
  const resolve =
    EXACT_DESCRIPTIONS.get(name)?.get(description) ??
    TRUNCATED_DESCRIPTIONS.get(name)?.get(description)
  return resolve ? resolve(t) : undefined
}

// Shown while cold agy ACP command discovery is pending; replaced once the host reports commands.
export const ANTIGRAVITY_FALLBACK_SLASH_COMMANDS: readonly SlashCommandSuggestion[] =
  Object.entries(ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS).flatMap(([name, byDescription]) => {
    const description = Object.keys(byDescription)[0]
    // Orca adds its own compact and usage rows where the chat supports them.
    if (!description || name === 'compact' || name === 'usage') {
      return []
    }
    return [
      {
        name,
        description,
        ...(name === 'goal' ? { builtin: true as const } : {})
      }
    ]
  })
