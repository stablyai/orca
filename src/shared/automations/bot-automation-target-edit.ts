// How an edit changes a bot automation's target and schedule; the desktop and the phone editors share it.
import type {
  Automation,
  AutomationBotResultsTo,
  AutomationBotTarget,
  AutomationUpdateInput
} from './automation-definition'
import {
  EVENT_ONLY_SCHEDULE,
  hasAutomationSchedule,
  isConnectorSource,
  type AutomationEventSource
} from '../automation-event-triggers'
import { sameBotAgentSetup } from '../bots/settings/bot-agent-setup'
import { botResultsPlace } from '../automation-bot-target'

type PostedResultsTo = Extract<AutomationBotResultsTo, object>

/** The same kind of post, to `place`; the host looks a typed name or link up again on save. */
export function withBotResultsPlace(resultsTo: PostedResultsTo, place: string): PostedResultsTo {
  if (place === botResultsPlace(resultsTo)) {
    return resultsTo
  }
  return 'channel' in resultsTo ? { channel: place } : { linearIssue: place }
}

export type BotResultsToChoice =
  | 'chat'
  | 'new-chat'
  | 'thread'
  | 'owner'
  | 'channel'
  | 'linear'
  | 'none'

/** The part of a target that says where its results go. */
export type BotResultsTarget = Pick<AutomationBotTarget, 'resultsTo' | 'showRunChat'>

/** Whether each run's own chat is listed under the bot; a run in a chat has none of its own. */
export function showsRunChat(
  target: BotResultsTarget & Pick<AutomationBotTarget, 'runsIn'>
): boolean {
  return target.showRunChat === true && target.resultsTo === 'none' && target.runsIn === 'new'
}

export function botResultsToChoice(
  target: BotResultsTarget & Pick<AutomationBotTarget, 'runsIn'>
): BotResultsToChoice {
  const { resultsTo } = target
  if (showsRunChat(target)) {
    return 'new-chat'
  }
  if (typeof resultsTo !== 'object') {
    return resultsTo
  }
  return 'channel' in resultsTo ? 'channel' : 'linear'
}

/** What a choice saves; showRunChat is always set, so spreading it over a target clears the last one. */
export function botResultsOf(choice: BotResultsToChoice): BotResultsTarget {
  switch (choice) {
    case 'new-chat':
      return { resultsTo: 'none', showRunChat: true }
    case 'channel':
      return { resultsTo: { channel: '' }, showRunChat: undefined }
    case 'linear':
      return { resultsTo: { linearIssue: '' }, showRunChat: undefined }
    case 'chat':
    case 'thread':
    case 'owner':
    case 'none':
      return { resultsTo: choice, showRunChat: undefined }
  }
}

/** Events alone start it, and each has a thread to answer in (no webhook, Gmail or Calendar), as
 *  the host's check for results to the event's thread asks. */
export function botEventsHaveThreads(
  eventsOnly: boolean,
  triggers: readonly { source: AutomationEventSource }[]
): boolean {
  return (
    eventsOnly &&
    triggers.length > 0 &&
    triggers.every((trigger) => isConnectorSource(trigger.source))
  )
}

/** The place a channel or Linear result still needs before it can be saved, or null. */
export function missingBotResultsPlace(
  target: Pick<AutomationBotTarget, 'resultsTo'>
): 'channel' | 'linear' | null {
  const { resultsTo } = target
  if (typeof resultsTo !== 'object') {
    return null
  }
  // A key, a link or a saved ref; the host looks it up on save.
  if ('channel' in resultsTo) {
    return resultsTo.channel.trim() ? null : 'channel'
  }
  return resultsTo.linearIssue.trim() ? null : 'linear'
}

/** The target as saved: a typed channel or issue loses its surrounding spaces. */
export function trimmedBotTarget(target: AutomationBotTarget): AutomationBotTarget {
  return typeof target.resultsTo === 'object'
    ? {
        ...target,
        resultsTo: withBotResultsPlace(target.resultsTo, botResultsPlace(target.resultsTo).trim())
      }
    : target
}

function resultsKey(target: AutomationBotTarget): string {
  const { resultsTo } = target
  if (typeof resultsTo !== 'object') {
    return resultsTo
  }
  return 'channel' in resultsTo ? `channel:${resultsTo.channel}` : `linear:${resultsTo.linearIssue}`
}

/** Unchanged targets are left out of an edit. */
export function isSameBotTarget(
  left: AutomationBotTarget | undefined,
  right: AutomationBotTarget
): boolean {
  return (
    left !== undefined &&
    left.botId === right.botId &&
    left.runsIn === right.runsIn &&
    left.chat?.sessionId === right.chat?.sessionId &&
    resultsKey(left) === resultsKey(right) &&
    Boolean(left.letBotReact) === Boolean(right.letBotReact) &&
    Boolean(left.showRunChat) === Boolean(right.showRunChat) &&
    sameBotAgentSetup(left.agentSetup, right.agentSetup)
  )
}

/**
 * The schedule fields an edit sends: none while unchanged, the never-reached one for "Only on events".
 * Saved hours stay in the saved zone; only a first schedule takes `schedule.timezone`, when given.
 */
export function botSchedulePatch(
  eventsOnly: boolean,
  current: Pick<Automation, 'dtstart' | 'rrule'> | null,
  schedule: { rrule: string; dtstart: number; timezone?: string }
): Partial<Pick<AutomationUpdateInput, 'rrule' | 'dtstart' | 'timezone'>> {
  const scheduled = current === null || hasAutomationSchedule(current)
  if (eventsOnly) {
    return scheduled ? { ...EVENT_ONLY_SCHEDULE } : {}
  }
  // A picked schedule is new even when its rule matches the never-reached one.
  if (!scheduled) {
    return schedule
  }
  return current?.rrule === schedule.rrule
    ? {}
    : { rrule: schedule.rrule, dtstart: schedule.dtstart }
}
