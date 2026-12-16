// The agent and launch a bot automation's new conversations start on, and how a save compares them.
import * as z from 'zod'
import type { AutomationBotTarget } from '../automation-bot-target'
import { BOT_AGENTS, type Bot, type BotAgent } from '../bot-types'
import { BotLaunchSchema, botLaunchFromChoices } from './bot-launch'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import {
  isAntigravityLeveledModel,
  parseAntigravityLevelModelId
} from '../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { piModelOptionIdRefusal } from '../agent-session/options/catalog-providers/agent-session-option-catalog-pi'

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

export type BotSetupEditFields = { agent?: BotAgent; model?: string | null; effort?: string | null }
export type MergeBotAgentSetupOptions = {
  reconcileModelOptions?: (
    agent: BotAgent,
    modelId: string,
    carried: Readonly<Record<string, string>>
  ) => Record<string, string>
}
export type MergeBotAgentSetupResult =
  | { ok: true; setup: Partial<BotAgentSetup> }
  | { ok: false; message: string }

/** Pure merge of a partial setup edit onto `base`. */
export function mergeBotAgentSetup(
  base: Partial<BotAgentSetup>,
  edit: BotSetupEditFields,
  opts?: MergeBotAgentSetupOptions
): MergeBotAgentSetupResult {
  const agent = edit.agent ?? base.agent
  const kept = base.agent !== undefined && agent !== base.agent ? undefined : base.launch
  const model = edit.model === null ? undefined : (edit.model ?? kept?.model)
  const leveled = Boolean(agent && model && isAntigravityLeveledModel(agent, model))
  const parsed = leveled && model ? parseAntigravityLevelModelId(model) : null
  if (typeof edit.effort === 'string' && parsed && parsed.level !== edit.effort) {
    return {
      ok: false,
      message: `Model "${model}" already includes effort "${parsed.level}"; omit --effort or use "${parsed.family}" with --effort ${edit.effort}.`
    }
  }
  const options =
    edit.model === null
      ? typeof edit.effort === 'string'
        ? { effort: edit.effort }
        : {}
      : leveled
        ? {}
        : typeof edit.model === 'string' &&
            kept?.model !== edit.model &&
            kept?.options &&
            Object.keys(kept.options).length > 0 &&
            agent &&
            opts?.reconcileModelOptions
          ? opts.reconcileModelOptions(agent, edit.model, kept.options)
          : { ...kept?.options }
  if (edit.model !== null && !leveled) {
    if (edit.effort === null) {
      delete options.effort
    } else if (typeof edit.effort === 'string') {
      options.effort = edit.effort
    }
  }
  const launch = botLaunchFromChoices({ ...(model ? { model } : {}), options })
  if (
    (typeof edit.model === 'string' && launch?.model !== edit.model) ||
    (typeof edit.effort === 'string' && !leveled && launch?.options?.effort !== edit.effort) ||
    (launch && !BotLaunchSchema.safeParse(launch).success)
  ) {
    return { ok: false, message: 'Invalid launch choice' }
  }
  const piRefusal =
    agent === 'pi' && launch?.model ? piModelOptionIdRefusal(launch.model) : undefined
  return piRefusal
    ? { ok: false, message: piRefusal }
    : { ok: true, setup: { ...(agent ? { agent } : {}), ...(launch ? { launch } : {}) } }
}
