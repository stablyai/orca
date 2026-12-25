import type { BotGroup } from '../bot-group'

export const compactRoomBots = [
  { id: 'scout', name: 'Scout' },
  { id: 'sage', name: 'Sage' }
]

type Member = 'scout' | 'sage'

const REPLIES = {
  Scout: { mode: { kind: 'bot', botId: 'scout' }, ids: ['scout'] },
  Sage: { mode: { kind: 'bot', botId: 'sage' }, ids: ['sage'] },
  'All bots': { mode: { kind: 'all' }, ids: ['scout', 'sage'] },
  'Only when mentioned': { mode: { kind: 'mentions' }, ids: [] }
} satisfies Record<string, { mode: BotGroup['replyMode']; ids: Member[] }>

const NAMES: readonly { text: string; ids: Member[] }[] = [
  { text: '', ids: [] },
  { text: '@Scout ', ids: ['scout'] },
  { text: '@Sage ', ids: ['sage'] },
  { text: '@everyone ', ids: ['scout', 'sage'] }
]

export type CompactAudienceCase = {
  replyMode: BotGroup['replyMode']
  reply: Member | null
  draft: string
  named: Member[]
  picked: Member[]
  title: string
}

/** Replies, Reply and a typed name in every combination, for each client to send its own way. */
export const compactAudienceCases: CompactAudienceCase[] = Object.entries(REPLIES).flatMap(
  ([replies, { mode, ids }]) =>
    ([null, 'scout', 'sage'] as const).flatMap((reply) =>
      NAMES.flatMap((name) =>
        ['/compact', '/compact keep what @Scout said'].map((command) => ({
          replyMode: mode,
          reply,
          draft: `${name.text}${command}`,
          named: name.ids,
          picked: ids,
          title: `Replies ${replies}, Reply ${reply ?? 'none'}, "${name.text}${command}"`
        }))
      )
    )
)

export function compactRoom(replyMode: BotGroup['replyMode']): BotGroup {
  return {
    id: 'group-1',
    hostId: 'local',
    name: 'Trip',
    folder: 'trip',
    folderWorkspaceId: 'ws-1',
    replyMode,
    revision: 1,
    members: compactRoomBots.map(({ id }) => ({ botId: id, sessionId: `session-${id}` })),
    createdAt: 1
  }
}

/** The Replies control's words when these members compact, by the Replies setting or by name. */
export function compactLabel(ids: readonly Member[], byReplies: boolean): string {
  if (ids.length === 2) {
    return byReplies ? 'All bots' : 'All bots \u00b7 2'
  }
  return ids.length === 0 ? 'Only when mentioned' : ids[0] === 'scout' ? 'Scout' : 'Sage'
}
