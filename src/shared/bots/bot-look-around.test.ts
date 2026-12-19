import { expect, it } from 'vitest'
import { BotSchema } from '../bot-types'
import { BotUpdate, applyBotUpdates } from '../rpc-contract/bots-params'
import { BotLookAroundSet } from '../rpc-contract/bots-look-around-params'
import {
  botForLookAround,
  botLookAround,
  LOOK_AROUND_AGENTS,
  lookAroundAgentChoices,
  lookAroundAgentPatch,
  lookAroundRuns
} from './bot-look-around'

it('round-trips an independent look launch without changing the bot or its schedule', () => {
  const bot = BotSchema.parse({
    id: 'bot-1',
    name: 'Hermes',
    hostId: 'local',
    folder: 'hermes',
    folderWorkspaceId: 'home-1',
    agent: 'claude',
    avatar: null,
    paused: false,
    launch: { model: 'opus', options: { effort: 'high' } },
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    createdAt: 1,
    updatedAt: 1,
    lookAround: {
      on: false,
      every: 'twice-daily',
      weekdaysOnly: false,
      focus: 'My PRs',
      since: 123
    }
  })
  const request = BotLookAroundSet.parse({
    botId: bot.id,
    agentSetup: { agent: 'codex', launch: { model: 'gpt-6.2-sol', options: { effort: 'medium' } } }
  })
  const patch = BotUpdate.parse({
    botId: bot.id,
    updates: { lookAround: { agentSetup: request.agentSetup } }
  })
  const saved = BotSchema.parse(JSON.parse(JSON.stringify(applyBotUpdates(bot, patch.updates))))
  expect(saved).toEqual({
    ...bot,
    lookAround: {
      ...bot.lookAround,
      agentSetup: {
        agent: 'codex',
        launch: { model: 'gpt-6.2-sol', options: { effort: 'medium' } }
      }
    }
  })
  expect(botForLookAround(saved)).toEqual({
    ...saved,
    agent: 'codex',
    launch: { model: 'gpt-6.2-sol', options: { effort: 'medium' } }
  })
  const edited = applyBotUpdates(saved, { lookAround: { focus: 'My issues' } })
  expect(edited.lookAround?.agentSetup).toEqual({
    agent: 'codex',
    launch: { model: 'gpt-6.2-sol', options: { effort: 'medium' } }
  })
  const cleared = BotSchema.parse(
    JSON.parse(
      JSON.stringify(
        applyBotUpdates(
          saved,
          BotUpdate.parse({ botId: bot.id, updates: { lookAround: { agentSetup: null } } }).updates
        )
      )
    )
  )
  expect(cleared).toEqual(bot)
  expect(botForLookAround(cleared)).toEqual(bot)
  const agentOnly = applyBotUpdates(
    bot,
    BotUpdate.parse({ botId: bot.id, updates: { lookAround: { agentSetup: { agent: 'codex' } } } })
      .updates
  )
  expect(botForLookAround(agentOnly)).toEqual({
    ...agentOnly,
    agent: 'codex',
    launch: undefined
  })
  const degraded = BotSchema.parse({
    ...bot,
    lookAround: { ...bot.lookAround, agentSetup: { agent: 'grok' } }
  })
  expect(degraded.lookAround?.agentSetup).toBeUndefined()
  expect(BotLookAroundSet.safeParse({ agentSetup: { agent: 'grok' } }).success).toBe(false)
  for (const agent of LOOK_AROUND_AGENTS) {
    expect(BotLookAroundSet.safeParse({ agentSetup: { agent } }).success).toBe(true)
  }
})

it('lets antigravity, hermes, and pi bots look around directly and unsupported bots via own agent', () => {
  const base = {
    id: 'bot-2',
    name: 'Homelab',
    hostId: 'local',
    folder: 'homelab',
    folderWorkspaceId: 'home-2',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    createdAt: 1,
    updatedAt: 1
  }
  for (const agent of ['antigravity', 'hermes', 'pi'] as const) {
    const supportedBot = BotSchema.parse({ ...base, agent })
    expect(lookAroundRuns(supportedBot)).toBe(true)
    expect(lookAroundAgentChoices(supportedBot.agent)).toEqual(['bot', ...LOOK_AROUND_AGENTS])
  }
  const grokBot = BotSchema.parse({ ...base, agent: 'grok' })
  expect(lookAroundRuns(grokBot)).toBe(false)
  expect(lookAroundAgentChoices(grokBot.agent)).toEqual([...LOOK_AROUND_AGENTS])
  const setup = { agent: 'hermes' as const, launch: { model: 'Qwen3.8-Flash-Next-Q8_0' } }
  const saved = applyBotUpdates(grokBot, { lookAround: { agentSetup: setup } })
  expect(lookAroundRuns(saved)).toBe(true)
  expect(botForLookAround(saved)).toMatchObject({ agent: 'hermes', launch: setup.launch })
  // Becoming able to run stamps when, so slots from before are not caught up.
  expect(saved.lookAround?.since).toBeGreaterThan(0)
  expect(lookAroundAgentPatch(botLookAround(saved), 'hermes')).toEqual(setup)
  expect(lookAroundAgentPatch(botLookAround(saved), 'antigravity')).toEqual({
    agent: 'antigravity'
  })
  const cleared = applyBotUpdates(saved, { lookAround: { agentSetup: null } })
  expect(lookAroundRuns(cleared)).toBe(false)
})

it('defaults routed local models to low effort in Look around unless effort is set', () => {
  const routeSettings = {
    agentModelRoutes: {
      hermes: [
        {
          model: 'Qwen3.8-Flash-Next-Q8_0',
          label: 'Qwen 3.8 Flash · oMLX',
          command: 'omlx-agent hermes Qwen3.8-Flash-Next-Q8_0',
          source: 'omlx-splash',
          efforts: ['low', 'medium', 'high']
        }
      ],
      pi: [
        {
          model: 'omlx-splash/Qwen4-35B-A3B-4bit',
          served: 'Qwen4-35B-A3B-4bit',
          label: 'Qwen 4 35B · oMLX',
          command: 'omlx-agent pi Qwen4-35B-A3B-4bit',
          source: 'omlx-splash',
          efforts: ['low', 'medium', 'high']
        }
      ]
    }
  }
  const hermesBot = {
    agent: 'hermes' as const,
    launch: { model: 'Qwen3.8-Flash-Next-Q8_0' }
  }
  expect(botForLookAround(hermesBot, routeSettings).launch).toEqual({
    model: 'Qwen3.8-Flash-Next-Q8_0',
    options: { effort: 'low' }
  })
  const explicitEffort = {
    agent: 'hermes' as const,
    launch: { model: 'Qwen3.8-Flash-Next-Q8_0', options: { effort: 'medium' } }
  }
  expect(botForLookAround(explicitEffort, routeSettings).launch).toEqual({
    model: 'Qwen3.8-Flash-Next-Q8_0',
    options: { effort: 'medium' }
  })
  const piOverride = {
    agent: 'antigravity' as const,
    lookAround: {
      on: true,
      every: 'every-4h' as const,
      weekdaysOnly: true,
      focus: '',
      agentSetup: {
        agent: 'pi' as const,
        launch: { model: 'omlx-splash/Qwen4-35B-A3B-4bit' }
      }
    }
  }
  expect(botForLookAround(piOverride, routeSettings)).toMatchObject({
    agent: 'pi',
    launch: {
      model: 'omlx-splash/Qwen4-35B-A3B-4bit',
      options: { effort: 'low' }
    }
  })
  const unrouted = { agent: 'claude' as const, launch: { model: 'sonnet' } }
  expect(botForLookAround(unrouted, routeSettings).launch).toEqual({ model: 'sonnet' })
})
