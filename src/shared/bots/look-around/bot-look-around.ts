// Look around: a bot reads what it can a few times a day and lists next steps under Up next.
// The setting lives on the bot; absent means on with the defaults, so existing bots get it too.
import type { BotFailure } from '../core/bot-failure-copy'
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { containsSecretLike } from '../../crash-reporting/crash-report-redaction'
import type { BotAgent } from '../../bot-types'
import { startOfLocalDay } from '../../automations/scheduling/automation-cron-occurrence'
import {
  customSlotMinutes,
  LOOK_AROUND_CUSTOM_DEFAULTS,
  lookAroundCustomProblem,
  LookAroundCustomSchema,
  LookAroundTimeZoneSchema,
  type LookAroundCustom
} from './bot-look-around-custom'

/** Only these agents have a place where Orca can hold a run to reads. */
export const LOOK_AROUND_AGENTS = ['claude', 'codex'] as const satisfies readonly BotAgent[]

export function lookAroundSupported(agent: string): boolean {
  return LOOK_AROUND_AGENTS.some((entry) => entry === agent)
}

/** The fixed schedules, kept as shortcuts next to Custom. While custom hours run, `every` holds
 *  the nearest of them, so a client that predates Custom shows a preset instead of failing. */
export const LOOK_AROUND_EVERY_CHOICES = [
  'every-4h',
  'every-2h',
  'twice-daily',
  'mornings'
] as const
export type LookAroundEvery = (typeof LOOK_AROUND_EVERY_CHOICES)[number]

/** Local hours each preset looks at; nothing runs at night. */
export const LOOK_AROUND_EVERY: Record<LookAroundEvery, readonly number[]> = {
  'every-4h': [8, 12, 16, 20],
  'every-2h': [8, 10, 12, 14, 16, 18, 20],
  'twice-daily': [8, 13],
  mornings: [8]
}

/** Each preset as Settings and the chat line say it. */
export const LOOK_AROUND_EVERY_LABELS: Record<LookAroundEvery, string> = {
  'every-4h': 'Every 4 hours, 8 AM to 8 PM',
  'every-2h': 'Every 2 hours, 8 AM to 8 PM',
  'twice-daily': 'Twice a day, 8 AM and 1 PM',
  mornings: 'Each morning at 8 AM'
}

export const LOOK_AROUND_FOCUS_MAX_LENGTH = 500

export const BotLookAroundSchema = lazyZodSchema(() =>
  z.object({
    on: z.boolean(),
    // A preset a newer client saved reads as the default rather than voiding the bot.
    every: z.enum(LOOK_AROUND_EVERY_CHOICES).catch('every-4h'),
    weekdaysOnly: z.boolean(),
    /** What to look for, in the owner's words; empty means anything waiting on them. */
    focus: z.string().max(LOOK_AROUND_FOCUS_MAX_LENGTH),
    /** When it was last turned on; a slot before it is never caught up. Absent: on all along. */
    since: z.number().optional(),
    /** Own interval and hours, run while `custom.on`; kept while a preset is picked, so Custom returns to them. */
    custom: LookAroundCustomSchema.optional().catch(undefined),
    /** The zone the hours are read in, taken from the client that set them. Absent (a setting saved
     *  before this existed): the clock of the computer running the bot. */
    timeZone: LookAroundTimeZoneSchema.optional().catch(undefined)
  })
)

export type BotLookAround = z.infer<typeof BotLookAroundSchema>

export const LOOK_AROUND_DEFAULTS: BotLookAround = {
  on: true,
  every: 'every-4h',
  weekdaysOnly: true,
  focus: ''
}

/** The zone this device's clock is in; a client stamps it on the hours it sets. */
export function deviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

/** The bot's setting, or the defaults when it has never been changed. */
export function botLookAround(bot: { lookAround?: BotLookAround }): BotLookAround {
  return bot.lookAround ?? LOOK_AROUND_DEFAULTS
}

/** Which day a look was, on the viewer's wall clock, for "Looked yesterday 4:12 PM". */
export function lookedDay(at: number, now: number): 'today' | 'yesterday' | 'earlier' {
  const day = startOfLocalDay(at)
  const today = startOfLocalDay(now)
  return day === today ? 'today' : day === startOfLocalDay(today - 1) ? 'yesterday' : 'earlier'
}

/** The preset nearest to custom hours, by looks a day, for clients that know only presets. */
function nearestPreset(custom: LookAroundCustom): LookAroundEvery {
  const looks = customSlotMinutes(custom).length
  return looks >= 5
    ? 'every-2h'
    : looks >= 3
      ? 'every-4h'
      : looks === 2
        ? 'twice-daily'
        : 'mornings'
}

/** Only the fields an edit names change, so two quick edits never undo each other. Turning it on
 *  stamps when, so a slot from before is never caught up. Picking a preset turns custom hours off;
 *  while they run, `every` follows them. */
export function patchLookAround(
  setting: BotLookAround,
  patch: Partial<Omit<BotLookAround, 'since' | 'custom'>> & { custom?: Partial<LookAroundCustom> },
  now: number
): BotLookAround {
  const on = patch.on ?? setting.on
  const since = on && !setting.on ? now : setting.since
  let custom = setting.custom
  if (patch.custom) {
    custom = { ...LOOK_AROUND_CUSTOM_DEFAULTS, ...setting.custom, ...patch.custom }
  } else if (patch.every !== undefined && custom?.on) {
    custom = { ...custom, on: false }
  }
  const running = custom?.on && !lookAroundCustomProblem(custom) ? custom : null
  const timeZone = patch.timeZone ?? setting.timeZone
  return {
    on,
    every: running ? nearestPreset(running) : (patch.every ?? setting.every),
    weekdaysOnly: patch.weekdaysOnly ?? setting.weekdaysOnly,
    focus: patch.focus ?? setting.focus,
    ...(since !== undefined ? { since } : {}),
    ...(custom ? { custom } : {}),
    ...(timeZone ? { timeZone } : {})
  }
}

/** The custom interval and hours while they run; a saved one that can't run reads as the preset. */
export function lookAroundCustomOf(
  setting: Pick<BotLookAround, 'custom'>
): LookAroundCustom | null {
  return setting.custom?.on && !lookAroundCustomProblem(setting.custom) ? setting.custom : null
}

/** The custom hours an edit leaves: what it names laid over what is saved (or the defaults), or why
 *  they can't run. Settings, the CLI and bots.update all check an edit here. */
export function lookAroundCustomMerged(
  before: Pick<BotLookAround, 'custom'>,
  named: Partial<LookAroundCustom> | undefined
): { custom: LookAroundCustom } | { problem: string } {
  const custom = { ...LOOK_AROUND_CUSTOM_DEFAULTS, ...before.custom, ...named }
  const problem = lookAroundCustomProblem(custom)
  return problem ? { problem } : { custom }
}

/** `lookAroundCustomMerged` for a Settings edit of the custom hours: one that names a part while
 *  the hours are off is stale (another client chose a preset) and is refused, not turned on. */
export function lookAroundCustomForUpdate(
  before: Pick<BotLookAround, 'custom'>,
  named: Partial<LookAroundCustom>
): { custom: LookAroundCustom } | { problem: string } {
  return named.on === undefined && before.custom?.on !== true
    ? { problem: 'Custom hours are not on; choose Custom first.' }
    : lookAroundCustomMerged(before, named)
}

/** What `orca bot look-around set` leaves running: `custom` is its choice for `--every` (a preset
 *  turns custom off), or absent `--every` keeps what runs. Returns the full custom hours with
 *  what the edit names laid over what is saved (or the defaults), or why they can't run. */
export function lookAroundCustomAfter(
  before: Pick<BotLookAround, 'custom'>,
  choice: LookAroundEvery | 'custom' | undefined,
  named: Partial<Omit<LookAroundCustom, 'on'>> | undefined
): { custom?: LookAroundCustom } | { problem: string } {
  const runsCustom = choice === undefined ? before.custom?.on === true : choice === 'custom'
  if (!runsCustom) {
    return named ? { problem: '--interval, --from and --to need --every custom.' } : {}
  }
  return lookAroundCustomMerged(before, { ...named, on: true })
}

/** `lookAroundCustomAfter` for an edit that may not touch the schedule: a focus, zone or on/off edit
 *  leaves the saved hours as they are. */
export function lookAroundCustomForEdit(
  before: Pick<BotLookAround, 'custom'>,
  edit: { every?: LookAroundEvery | 'custom'; custom?: Partial<Omit<LookAroundCustom, 'on'>> }
): { custom?: LookAroundCustom } | { problem: string } {
  return edit.every === undefined && edit.custom === undefined
    ? {}
    : lookAroundCustomAfter(before, edit.every, edit.custom)
}

/** Minutes after midnight each look starts at on a day the setting runs, earliest first. */
export function lookAroundSlotMinutes(setting: Pick<BotLookAround, 'every' | 'custom'>): number[] {
  const custom = lookAroundCustomOf(setting)
  return custom
    ? customSlotMinutes(custom)
    : LOOK_AROUND_EVERY[setting.every].map((hour) => hour * 60)
}

/** The least time between two looks on a day, for "one interval after the first conversation";
 *  one look a day waits a day, as Each morning does. */
export function lookAroundIntervalMs(setting: Pick<BotLookAround, 'every' | 'custom'>): number {
  const custom = lookAroundCustomOf(setting)
  if (custom) {
    const gap = customSlotMinutes(custom).length === 1 ? 24 * 60 : custom.intervalMinutes
    return gap * 60 * 1000
  }
  const [first, second] = LOOK_AROUND_EVERY[setting.every]
  const gap = first !== undefined && second !== undefined ? second - first : 24
  return gap * 60 * 60 * 1000
}

export const SUGGESTION_LIMITS = {
  title: 80,
  why: 400,
  ask: 2000,
  /** Per look. */
  perRun: 5,
  /** Shown before "Show N more". */
  shown: 3
} as const

export const SUGGESTION_SOURCES = ['slack', 'linear', 'github'] as const
export type SuggestionSource = (typeof SUGGESTION_SOURCES)[number]

/** One next step, as clients draw it. */
export type Suggestion = {
  id: string
  title: string
  why: string
  /** The message Start puts in the bot's message box. */
  ask: string
  link?: string
  /** Read from the link's host, for its mark and label. */
  source?: SuggestionSource
  createdAt: number
}

export type UpNextState = {
  lastLookedAt?: number
  /** How long the last look took. */
  tookMs?: number
  nextAt?: number
  /** The zone the host reads the hours in: the setting's, else the host computer's own. */
  timeZone?: string
  /** A slot the host slept through is owed now; it starts once the host is in full wake. */
  dueNow?: true
  running: boolean
  /** The running look's session, whose steps clients can show; absent while no look runs. */
  runSessionId?: string
  /** The last finished look's session, so clients can read whether its usage limit stopped it. */
  lastSessionId?: string
  /** When the owner last saw Up next, 0 if never; suggestions made after it are new. */
  seenAt: number
  /** Why the last look failed; its older suggestions stay listed. */
  error?: string
  /** `error` by code, for clients to translate; read with `readBotFailure`. */
  failure?: BotFailure
}

/** The bot's Up next list and when it last looked; absent when Look around is off. */
export type BotUpNext = { state: UpNextState; items: Suggestion[] }

/** A link as the thing it names: lower case, no query or fragment, and no tail past a GitHub PR or
 *  issue number or a Linear issue key, so `…/pull/12/files#r1` and `…/pull/12` are one. */
function normalizedLink(link: string): string | null {
  try {
    const url = new URL(link)
    const parts = url.pathname.toLowerCase().split('/').filter(Boolean)
    const github = parts.findIndex((part) => part === 'pull' || part === 'issues')
    const linear = parts.indexOf('issue')
    const kept =
      github !== -1 && /^\d+$/.test(parts[github + 1] ?? '')
        ? parts.slice(0, github + 2)
        : linear !== -1 && parts[linear + 1]
          ? parts.slice(0, linear + 2)
          : parts
    return `${url.hostname.toLowerCase().replace(/^www\./, '')}/${kept.join('/')}`
  } catch {
    return null
  }
}

/** What makes two suggestions the same: the thing their link names, else their title. */
export function suggestionKey(suggestion: { title: string; link?: string }): string {
  const link = suggestion.link ? normalizedLink(suggestion.link) : null
  return link ? `link:${link}` : `title:${suggestionTitleKey(suggestion.title)}`
}

/** Titles match ignoring case and spacing, so a reworded-by-whitespace title is the same one. */
export function suggestionTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, ' ').trim()
}

export function suggestionSource(link: string | undefined): SuggestionSource | undefined {
  if (!link) {
    return undefined
  }
  try {
    const host = new URL(link).hostname
    if (host === 'slack.com' || host.endsWith('.slack.com')) {
      return 'slack'
    }
    if (host === 'linear.app' || host.endsWith('.linear.app')) {
      return 'linear'
    }
    return host === 'github.com' || host.endsWith('.github.com') ? 'github' : undefined
  } catch {
    return undefined
  }
}

/** A short name for a suggestion's link: `repo#12` or `repo` for GitHub, the issue key for Linear, else the host. */
export function suggestionLinkLabel(link: string): string {
  try {
    const url = new URL(link)
    const parts = url.pathname.split('/').filter(Boolean)
    const github = /^(pull|issues)$/.test(parts[2] ?? '') && /^\d+$/.test(parts[3] ?? '')
    if (suggestionSource(link) === 'github' && parts[1]) {
      return github ? `${parts[1]}#${parts[3]}` : parts[1]
    }
    const linearIssue = parts.indexOf('issue')
    if (suggestionSource(link) === 'linear' && linearIssue !== -1 && parts[linearIssue + 1]) {
      return parts[linearIssue + 1]
    }
    return url.hostname.replace(/^www\./, '')
  } catch {
    return link
  }
}

/** Credential-shaped query or fragment names a link could carry, e.g. `?access_token=`. */
const CREDENTIAL_PARAM =
  /token|secret|passw|api[_-]?key|access[_-]?key|signature|^sig$|auth|credential|session/i

/** A link that names a credential in its text, or in a query or fragment parameter. */
export function linkCarriesCredential(link: string): boolean {
  if (containsSecretLike(link)) {
    return true
  }
  try {
    const url = new URL(link)
    const names = [
      ...url.searchParams.keys(),
      ...new URLSearchParams(url.hash.replace(/^#/, '')).keys()
    ]
    return (
      url.username !== '' ||
      url.password !== '' ||
      names.some((name) => CREDENTIAL_PARAM.test(name))
    )
  } catch {
    return true
  }
}
