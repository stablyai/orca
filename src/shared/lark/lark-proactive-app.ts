// Which Feishu/Lark app sends a bot's own message: a named one, the bot's preferred one, or its
// only one. A bot bound to several apps must name a preferred app rather than have one guessed.
import type { Bot } from '../bot-types'
import { botLarkApps } from '../bot-types'

/** Why a bot's proactive Feishu/Lark send cannot pick an app; the words live with the refusal line. */
export type LarkProactiveAppRefusal =
  | 'no_feishu_app'
  | 'app_not_found'
  | 'app_ambiguous'
  | 'preferred_app_unavailable'

export type LarkProactiveAppChoice =
  | { ok: true; appId: string; via: 'named' | 'preferred' | 'only' }
  | {
      ok: false
      refusal: LarkProactiveAppRefusal
      /** The apps the bot has now, for refusals that name the bound ones. */
      appIds?: string[]
      /** A preferred app that is gone, for the refusal that is about it. */
      staleAppId?: string
    }

/** The app a proactive send goes through: `named` (CLI `--app`, or a saved choice) always wins,
 *  then the bot's preferred app, then its only app. Several apps and no preference refuse rather
 *  than post through one nobody chose. */
export function chooseLarkProactiveApp(
  bot: Pick<Bot, 'larkApps' | 'preferredLarkAppId'>,
  named?: string
): LarkProactiveAppChoice {
  const appIds = botLarkApps(bot).map((app) => app.appId)
  if (named) {
    return appIds.includes(named)
      ? { ok: true, appId: named, via: 'named' }
      : { ok: false, refusal: 'app_not_found', appIds }
  }
  if (appIds.length === 0) {
    return { ok: false, refusal: 'no_feishu_app' }
  }
  const preferred = bot.preferredLarkAppId
  if (preferred) {
    return appIds.includes(preferred)
      ? { ok: true, appId: preferred, via: 'preferred' }
      : // The preferred app was removed or replaced: say so, naming it, instead of posting elsewhere.
        { ok: false, refusal: 'preferred_app_unavailable', appIds, staleAppId: preferred }
  }
  return appIds.length === 1
    ? { ok: true, appId: appIds[0]!, via: 'only' }
    : { ok: false, refusal: 'app_ambiguous', appIds }
}

/** The bot's preferred app record, when it is still one of its bound apps. */
export function preferredLarkApp(bot: Pick<Bot, 'larkApps' | 'preferredLarkAppId'>) {
  const preferred = bot.preferredLarkAppId
  return preferred ? (botLarkApps(bot).find((app) => app.appId === preferred) ?? null) : null
}

/** Enough of an App ID to tell two apps of the same name apart, without printing the whole id. */
export function larkAppShortId(appId: string): string {
  return appId.slice(-6)
}

/** The app's own name, or the bot's when it has none. */
export function larkAppName(
  app: { botName?: string; tenantName?: string },
  fallback: string
): string {
  return app.botName?.trim() || app.tenantName?.trim() || fallback
}

/** What one app is called where a person chooses between apps: its name, then its App ID tail, so
 *  two apps with the same name stay distinguishable. */
export function larkProactiveAppName(
  app: { appId: string; botName?: string; tenantName?: string },
  fallback: string
): string {
  return `${larkAppName(app, fallback)} · ${larkAppShortId(app.appId)}`
}
