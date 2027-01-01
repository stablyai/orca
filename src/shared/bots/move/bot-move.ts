/** One move of a bot between two computers. `moveId` is never used again. */
export type BotMoveIdentity = {
  moveId: string
  botId: string
  installationId: string
  targetInstallationId: string
}

/** What the computer a bot moves to has saved about one move. Once decided it never changes. */
export type BotArrivalState = {
  move: BotMoveIdentity
  state: 'arriving' | 'arrived' | 'cancelled'
}
