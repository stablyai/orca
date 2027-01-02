// Release gate for the levels Member and Admin on shared bots, and for the settings an Admin gets. Off,
// no window offers or names them, and whoever gets a bot has all of it, as before.
const BOT_LEVELS_RELEASED = false

export function isBotLevelsReleased(): boolean {
  return BOT_LEVELS_RELEASED
}
