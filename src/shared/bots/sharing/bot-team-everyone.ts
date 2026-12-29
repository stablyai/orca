/** The Share window's row, as the bot's host answers it. */
export type BotTeamEveryoneView = {
  teamName: string
  on: boolean
  /** Shares that come from the team alone. */
  teamShareIds: string[]
  /** Shares of people on the team who were added by hand too. */
  byHandToo: string[]
  /** Off, and the team doesn't fit beside the people added by hand. */
  tooMany: boolean
  /** On: people of the team it has no room for. */
  leftOut: number
  /** The list couldn't be read for so long that the team's people wait. */
  paused: boolean
}
