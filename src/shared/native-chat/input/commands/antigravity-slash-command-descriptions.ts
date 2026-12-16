type SlashCommandTranslator = (key: string, fallback: string) => string

type AntigravitySlashCommandDescriptionCopy = Record<
  string,
  Record<string, (t: SlashCommandTranslator) => string>
>

// Built-in commands reported by `agy` over ACP (`available_commands_update`).
// Match by both command name and exact English text so user-defined commands or
// updated upstream prose pass through unchanged.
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
