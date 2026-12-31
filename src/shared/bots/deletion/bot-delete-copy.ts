/** What the Delete question says, on the desktop and the phone. */
import { joinSentences } from '#shared/text/sentence-joining'
import type { BotDeletePlan } from './bot-delete-plan'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string
/** The agents' names as one list, joined the way the language does it. */
type NameAgents = (agents: readonly string[]) => string

function folderSentence(t: Translate, folder: BotDeletePlan['folder']): string {
  switch (folder) {
    case 'trash':
      return t('bots.delete.trash', 'Its folder, with its soul and memory, moves to the Trash.')
    case 'recycle-bin':
      return t(
        'bots.delete.recycleBin',
        'Its folder, with its soul and memory, moves to the Recycle Bin.'
      )
    case 'no-trash':
      return t(
        'bots.delete.noTrash',
        'Its folder, with its soul and memory, stays: that computer has no Trash.'
      )
    case 'in-use':
      return t('bots.delete.inUse', 'Its folder stays: a project or workspace is inside.')
    case 'not-its-own':
      return t('bots.delete.notItsOwn', "Its folder stays: it may not be only this bot's.")
    case 'gone':
      return ''
  }
}

export function agentCopiesText(
  t: Translate,
  plans: readonly Pick<BotDeletePlan, 'agentCopiesGo' | 'agentsKeepingCopies'>[],
  nameAgents: NameAgents
): string {
  const all = (key: 'agentCopiesGo' | 'agentsKeepingCopies') =>
    [...new Set(plans.flatMap((plan) => plan[key]))].sort()
  const [go, agents] = [all('agentCopiesGo'), all('agentsKeepingCopies')]
  return joinSentences([
    go.length === 0
      ? ''
      : t('bots.delete.agentCopiesGo', 'The chat copies in {{agents}} are deleted too.', {
          agents: nameAgents(go)
        }),
    agents.length === 0
      ? ''
      : t('bots.delete.agentCopies', '{{agents}} keep their own copies of the chats.', {
          agents: nameAgents(agents),
          count: agents.length,
          defaultValue_one: '{{agents}} keeps its own copy of the chats.'
        })
  ])
}

export const copiesLeftText = (
  t: Translate,
  agents: readonly string[],
  nameAgents: NameAgents
): string =>
  t(
    'bots.delete.copiesLeft',
    'Some chat copies stay in {{agents}}, because they may still be in use.',
    { agents: nameAgents(agents) }
  )

export function botDeleteText(
  t: Translate,
  plan: BotDeletePlan,
  nameAgents: NameAgents,
  /** The first answer no longer held, so the person is asked again. */
  again = false
): string {
  return joinSentences([
    again
      ? t(
          'bots.delete.changed',
          "What deleting it does has changed, so it hasn't been deleted yet."
        )
      : '',
    plan.shared
      ? t(
          'bots.delete.chatsShared',
          "All its chats are deleted for good, also those of people it's shared with."
        )
      : t('bots.delete.chats', 'Its chats are deleted for good.'),
    folderSentence(t, plan.folder),
    agentCopiesText(t, [plan], nameAgents)
  ])
}
