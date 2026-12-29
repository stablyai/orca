import { isTeamShareId, type TeamRole } from './bot-share-role'

/** The Share window's row, as the bot's host answers it. */
export type BotTeamEveryoneView = {
  /** Sent back with the switch, so it is this team that gets the bot. */
  orgId: string
  ownerId: string
  teamName: string
  on: boolean
  /** False while the saved teams can't be read: whether it is on is not known. */
  readable: boolean
  /** People of the team there is no room for; null while the list isn't known. */
  leftOut: number | null
  /** Its people wait: the team's list is too old, or its owner isn't on it or not signed in here. */
  paused: boolean
  /** By share, declined ones too: the team role of each account on the list that is on the team. One by
   *  hand has full access whatever it says. */
  roles: Record<string, TeamRole>
  /** The shares of the team that were declined and can be asked again now. */
  askAgain: string[]
}

/** What a share gives now, to name it: null while it gives nothing, or that isn't known. */
export function teamAccessNow(
  everyone: Pick<BotTeamEveryoneView, 'roles' | 'paused'>,
  shareId: string
): 'full' | 'member' | null {
  if (!isTeamShareId(shareId)) {
    return 'full'
  }
  const role = everyone.roles[shareId]
  return role === 'member' ? 'member' : role && !everyone.paused ? 'full' : null
}

/** Whether somebody in by hand would have as much from the team alone: its owners and admins, as long
 *  as it has room for everybody. */
export function teamGivesAsMuch(
  everyone: Pick<BotTeamEveryoneView, 'roles' | 'leftOut'>,
  { shareId, accepted }: { shareId: string; accepted: boolean }
): boolean {
  return accepted && everyone.leftOut === 0 && (everyone.roles[shareId] ?? 'member') !== 'member'
}
