/** What the Delete question says, on the desktop and the phone. */
import { joinSentences } from '#shared/text/sentence-joining'
import type { BotDeletePlan } from './bot-delete-plan'

type Translate = (key: string, fallback: string, values?: Record<string, unknown>) => string
/** The agents' names as one list, joined the way the language does it. */
type NameAgents = (agents: readonly string[]) => string

function filesSentence(t: Translate, folder: BotDeletePlan['folder']): string {
  switch (folder) {
    case 'trash':
      return t('bots.delete.trash', 'Its files move to the Trash.')
    case 'recycle-bin':
      return t('bots.delete.recycleBin', 'Its files move to the Recycle Bin.')
    case 'no-trash':
      return t('bots.delete.noTrash', 'Its files stay on that computer.')
    case 'in-use':
      return t('bots.delete.inUse', 'Its folder stays, because a project or workspace is inside.')
    case 'not-its-own':
      return t('bots.delete.notItsOwn', 'Its folder stays, because something else may use it.')
    case 'gone':
      return ''
  }
}

export function agentCopiesText(
  t: Translate,
  agents: readonly string[],
  nameAgents: NameAgents
): string {
  return agents.length === 0
    ? ''
    : t('bots.delete.agentCopies', '{{agents}} keep their own copies of the chats.', {
        agents: nameAgents(agents),
        count: agents.length,
        defaultValue_one: '{{agents}} keeps its own copy of the chats.'
      })
}

export const copiesLeftText = (
  t: Translate,
  agents: readonly string[],
  nameAgents: NameAgents
): string =>
  t(
    'bots.delete.copiesLeft',
    "Some chats are still in {{agents}}, because they're in use or couldn't be deleted.",
    { agents: nameAgents(agents) }
  )

export function botDeleteText(
  t: Translate,
  name: string,
  plan: BotDeletePlan,
  nameAgents: NameAgents,
  /** The first answer no longer held, so the person is asked again. */
  again = false
): string {
  return joinSentences([
    again
      ? t('bots.delete.changed', "Something changed, so {{name}} wasn't deleted yet.", { name })
      : '',
    plan.shared
      ? t(
          'bots.delete.chatsShared',
          "This permanently deletes {{name}} and everyone's chats with it.",
          { name }
        )
      : t('bots.delete.chats', 'This permanently deletes {{name}} and all its chats.', { name }),
    filesSentence(t, plan.folder),
    agentCopiesText(t, plan.agentsKeepingCopies, nameAgents)
  ])
}
