import type { SlashCommandSuggestion } from './native-chat-slash-commands'

type SlashCommandTranslator = (key: string, fallback: string) => string

type AntigravitySlashCommandDescriptionCopy = Record<
  string,
  Record<string, (t: SlashCommandTranslator) => string>
>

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

export function localizeAntigravitySlashCommandDescription(
  name: string,
  description: string | undefined,
  t: SlashCommandTranslator
): string | undefined {
  if (!description) {
    return undefined
  }
  const byDescription = Object.hasOwn(ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS, name)
    ? ANTIGRAVITY_SLASH_COMMAND_DESCRIPTIONS[name]
    : undefined
  return byDescription && Object.hasOwn(byDescription, description)
    ? byDescription[description](t)
    : undefined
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
