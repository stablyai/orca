export class BotGroupMemberAgentMismatchError extends Error {
  constructor() {
    super('The group member session does not match the bot agent')
  }
}
