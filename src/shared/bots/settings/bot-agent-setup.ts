// The agent and launch a bot automation's new conversations start on, and how a save compares them.
import * as z from 'zod'
import type { AutomationBotTarget } from '../../automation-bot-target'
import { BOT_AGENTS, type Bot, type BotAgent } from '../../bot-types'
import { BotLaunchSchema, botLaunchFromChoices } from '../chats/bot-launch'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** An agent with the launch that belongs to it; a launch never rides into another agent. */
export const BotAgentSetupSchema = lazyZodSchema(() =>
  z.object({ agent: z.enum(BOT_AGENTS), launch: BotLaunchSchema.optional() }).strict()
)

export type BotAgentSetup = z.infer<typeof BotAgentSetupSchema>

function launchKey(setup: BotAgentSetup | undefined): string {
  const options = Object.entries(setup?.launch?.options ?? {}).sort(([a], [b]) =>
    a.localeCompare(b)
  )
  return JSON.stringify([setup?.agent ?? null, setup?.launch?.model ?? null, options])
}

export function sameBotAgentSetup(
  left: BotAgentSetup | undefined,
  right: BotAgentSetup | undefined
): boolean {
  return launchKey(left) === launchKey(right)
}

/**
 * What a bot automation's runs start on: its own setup for runs in a new conversation, else the
 * bot's. A stored setup this build can't read (an agent since held back) falls back to the bot's.
 */
export function botAutomationSetup(
  target: Pick<AutomationBotTarget, 'runsIn' | 'agentSetup'>,
  bot: Pick<Bot, 'agent' | 'launch'>
): BotAgentSetup & { own: boolean } {
  const own = target.runsIn === 'new' ? BotAgentSetupSchema.safeParse(target.agentSetup) : null
  if (own?.success) {
    return { ...own.data, own: true }
  }
  return { agent: bot.agent, ...(bot.launch ? { launch: bot.launch } : {}), own: false }
}

/** The bot as a conversation on `setup` runs it: same folder, identity, memory and connectors. An
 *  explicit setup replaces the launch, on the bot's own agent too. */
export function botOnSetup<B extends Pick<Bot, 'agent' | 'launch'>>(
  bot: B,
  setup: BotAgentSetup
): B {
  return { ...bot, agent: setup.agent, launch: setup.launch }
}

export function chatRunAgentSetupRefusal(): string {
  return "A run in a chat continues on that chat's agent, so --agent, --model and --effort need --runs-in new."
}

/** Multiple models on the same provider can exhaust the same subscription. */
export function validFallbacks(
  primary: BotAgentSetup,
  first: BotAgentSetup,
  second?: BotAgentSetup
): boolean {
  const setups = second ? [primary, first, second] : [primary, first]
  return (
    new Set(setups.map((s) => s.agent)).size === setups.length &&
    setups.every(
      (s) =>
        s.agent === 'claude' ||
        s.agent === 'codex' ||
        (s.agent === 'antigravity' && /^gemini-[a-z0-9.-]+$/i.test(s.launch?.model ?? ''))
    )
  )
}

/** A bot switch can move an inherited primary onto a saved backup, which then adds nothing: drop it
 *  so the rest of the chain stays valid and usable. */
export function withoutBackupsOn(target: AutomationBotTarget, agent: string): AutomationBotTarget {
  const backups = [target.fallbackSetup, target.secondFallbackSetup].filter((s) => !!s)
  const [fallbackSetup, secondFallbackSetup] = backups.filter((s) => s.agent !== agent)
  if (target.agentSetup || backups.every((s) => s.agent !== agent)) {
    return target
  }
  const { fallbackSetup: _first, secondFallbackSetup: _second, ...rest } = target
  return {
    ...rest,
    ...(fallbackSetup ? { fallbackSetup } : {}),
    ...(secondFallbackSetup ? { secondFallbackSetup } : {})
  }
}

export type BotSetupEditFields = { agent?: BotAgent; model?: string | null; effort?: string | null }
type ReconcileOptions = (
  agent: BotAgent,
  modelId: string,
  carried: Readonly<Record<string, string>>
) => Record<string, string>

/** Pure merge of a partial setup edit onto `base`. */
export function mergeBotAgentSetup(
  base: Partial<BotAgentSetup>,
  edit: BotSetupEditFields,
  opts?: { reconcileModelOptions?: ReconcileOptions }
): { ok: true; setup: Partial<BotAgentSetup> } | { ok: false; reason: 'invalid_launch_choice' } {
  const agent = edit.agent ?? base.agent
  const kept = base.agent !== undefined && agent !== base.agent ? undefined : base.launch
  const model = edit.model === null ? undefined : (edit.model ?? kept?.model)
  const options =
    edit.model === null
      ? typeof edit.effort === 'string'
        ? { effort: edit.effort }
        : {}
      : typeof edit.model === 'string' &&
          kept?.model !== edit.model &&
          kept?.options &&
          Object.keys(kept.options).length > 0 &&
          agent &&
          opts?.reconcileModelOptions
        ? opts.reconcileModelOptions(agent, edit.model, kept.options)
        : { ...kept?.options }
  if (edit.model !== null && edit.effort !== undefined) {
    if (edit.effort === null) {
      delete options.effort
    } else {
      options.effort = edit.effort
    }
  }
  const launch = botLaunchFromChoices({ ...(model ? { model } : {}), options })
  return (typeof edit.model === 'string' && launch?.model !== edit.model) ||
    (typeof edit.effort === 'string' && launch?.options?.effort !== edit.effort)
    ? { ok: false, reason: 'invalid_launch_choice' }
    : { ok: true, setup: { ...(agent ? { agent } : {}), ...(launch ? { launch } : {}) } }
}
