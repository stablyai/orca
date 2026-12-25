import { parseBotAddress } from '../bot-roster'

export const BOT_HANDOFF_LAUNCH_RELAY_REFUSAL =
  'Model and effort overrides cannot be relayed to another runtime. Run the handoff on the bot’s Orca. Nothing was sent.'

export function hasBotHandoffLaunchOptions(params: unknown): boolean {
  return (
    typeof params === 'object' &&
    params !== null &&
    (('model' in params && params.model !== undefined) ||
      ('effort' in params && params.effort !== undefined))
  )
}

export function botHandoffLaunchRouteError(params: {
  to?: string
  type?: string
  chat?: string
  item?: unknown
  on?: unknown
  onClient?: unknown
  model?: string
  effort?: string
}): string | undefined {
  if (!hasBotHandoffLaunchOptions(params)) {
    return undefined
  }
  if (params.model === undefined) {
    return '--effort requires --model.'
  }
  if (params.on !== undefined || params.onClient !== undefined) {
    return BOT_HANDOFF_LAUNCH_RELAY_REFUSAL
  }
  if (
    !params.to ||
    parseBotAddress(params.to) === null ||
    params.type !== 'handoff' ||
    params.chat !== 'new' ||
    params.item !== undefined
  ) {
    return '--model and --effort require --to bot:<name> --type handoff --chat new (without --item).'
  }
  return undefined
}
