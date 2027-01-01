import type { BotWorkChoiceDefaults, BotWorkChoices, BotWorkChoicesEdit } from './bot-work-choices'

type BotWorkSwitch = {
  key: keyof BotWorkChoices
  isOn: (choices: BotWorkChoices) => boolean
  /** One bot's own answer; null follows its host's default again. */
  edit: (on: boolean | null) => BotWorkChoicesEdit
  editDefault: (on: boolean) => BotWorkChoiceDefaults
}

/** The two choices as Settings shows them, on every client: a switch each, on for the list's first value. */
export const BOT_WORK_SWITCHES: readonly BotWorkSwitch[] = [
  {
    key: 'codeWork',
    isOn: ({ codeWork }) => codeWork === 'workers',
    edit: (on) => ({ codeWork: on === null ? null : on ? 'workers' : 'self' }),
    editDefault: (on) => ({ botCodeWork: on ? 'workers' : 'self' })
  },
  {
    key: 'questions',
    isOn: ({ questions }) => questions === 'needs-you',
    edit: (on) => ({ questions: on === null ? null : on ? 'needs-you' : 'chat' }),
    editDefault: (on) => ({ botQuestions: on ? 'needs-you' : 'chat' })
  }
]

/** How the bot works now, from what its host answered; null from a host whose Orca keeps neither choice. */
export function listedBotWorkChoices(
  bot: Partial<BotWorkChoices> & { workChoiceDefaults?: BotWorkChoices }
): BotWorkChoices | null {
  const { workChoiceDefaults: defaults, codeWork, questions } = bot
  return defaults
    ? { codeWork: codeWork ?? defaults.codeWork, questions: questions ?? defaults.questions }
    : null
}
