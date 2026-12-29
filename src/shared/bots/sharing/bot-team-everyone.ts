/** The Share window's row, as the bot's host answers it. */
export type BotTeamEveryoneView = {
  /** Sent back with the switch, so it is this team that gets the bot. */
  orgId: string
  ownerId: string
  teamName: string
  on: boolean
  /** People of the team there is no room for; null while the list isn't known. */
  leftOut: number | null
  /** The team's list is too old, or the owner isn't seen on it: its people wait. */
  paused: boolean
  /** Shares that come from the team alone. */
  teamShareIds: string[]
  /** Shares made by hand whose person has only a Member's access, as their team role says. */
  memberShareIds: string[]
}
