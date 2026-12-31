import { describe, expect, it } from 'vitest'
import {
  buildFallbackOrchestrationStages,
  buildSequentialOrchestrationStages,
  parseBotGroupOrchestrationPlan,
  shouldOrchestrateBotGroupPost,
  withSynthesisStage,
  type OrchestrationBotCandidate
} from './bot-group-orchestration'

const WORKERS: OrchestrationBotCandidate[] = [
  { id: 'bot-arch', name: 'Architect', agent: 'claude', specialty: 'System design' },
  { id: 'bot-fe', name: 'Frontend', agent: 'claude', specialty: 'React UI' },
  { id: 'bot-rev', name: 'Reviewer', agent: 'codex', specialty: 'Security & edge cases' }
]

const COORDINATOR: OrchestrationBotCandidate = {
  id: 'bot-lead',
  name: 'Lead',
  agent: 'claude',
  specialty: 'Coordinator'
}

describe('parseBotGroupOrchestrationPlan', () => {
  it('parses a multi-stage DAG with parallel and serial stages and appends synthesis', () => {
    const reply = [
      'I will split design and UI in parallel, then run review.',
      '```orca-plan',
      JSON.stringify({
        summary: 'Parallel design & UI, then review',
        synthesize: true,
        stages: [
          {
            title: 'Design & UI',
            tasks: [
              { bot: 'Architect', instruction: 'Define the schema' },
              { bot: '@Frontend', instruction: 'Sketch the group card' }
            ]
          },
          {
            title: 'Review',
            tasks: [{ bot: 'Reviewer', instruction: 'Audit edge cases' }]
          }
        ]
      }),
      '```'
    ].join('\n')

    const parsed = parseBotGroupOrchestrationPlan(reply, WORKERS, true)
    expect(parsed.kind).toBe('plan')
    if (parsed.kind !== 'plan') {
      return
    }
    expect(parsed.summary).toBe('Parallel design & UI, then review')
    expect(parsed.synthesize).toBe(true)
    expect(parsed.stages).toHaveLength(2)
    expect(parsed.stages[0].tasks.map((task) => task.botId)).toEqual(['bot-arch', 'bot-fe'])
    expect(parsed.stages[1].tasks.map((task) => task.botId)).toEqual(['bot-rev'])

    const fullStages = withSynthesisStage(parsed.stages, COORDINATOR, parsed.synthesize)
    expect(fullStages).toHaveLength(3)
    expect(fullStages[2]).toMatchObject({
      kind: 'synthesize',
      tasks: [{ botId: 'bot-lead', botName: 'Lead', status: 'pending' }]
    })
  })

  it('returns direct when coordinator explicitly outputs empty stages', () => {
    const reply =
      'Quick answer: 42.\n```orca-plan\n{"summary":"Answered directly","stages":[]}\n```'
    expect(parseBotGroupOrchestrationPlan(reply, WORKERS, true)).toEqual({
      kind: 'direct',
      summary: 'Answered directly'
    })
  })

  it('deduplicates repeated bots within a stage, drops unknown bots, and enforces stage cap', () => {
    const stages = Array.from({ length: 9 }, (_, index) => ({
      title: `Stage ${index + 1}`,
      tasks: [
        { bot: 'Architect', instruction: 'First' },
        { bot: 'architect', instruction: 'Duplicate in same stage' },
        { bot: 'GhostBot', instruction: 'Does not exist' }
      ]
    }))
    const reply = `\`\`\`json\n${JSON.stringify({ stages })}\n\`\`\``
    const parsed = parseBotGroupOrchestrationPlan(reply, WORKERS, false)
    expect(parsed.kind).toBe('plan')
    if (parsed.kind !== 'plan') {
      return
    }
    expect(parsed.stages).toHaveLength(6)
    expect(parsed.stages[0].tasks).toHaveLength(1)
    expect(parsed.stages[0].tasks[0].botId).toBe('bot-arch')
    expect(parsed.synthesize).toBe(false)
  })

  it('falls back to mentioned bots or sequential relay when plan block is missing or malformed', () => {
    const group = {
      members: [
        { botId: 'bot-lead', sessionId: 's-lead' },
        { botId: 'bot-arch', sessionId: 's-arch' },
        { botId: 'bot-fe', sessionId: 's-fe' },
        { botId: 'bot-rev', sessionId: 's-rev' }
      ]
    }
    expect(parseBotGroupOrchestrationPlan('No plan here', WORKERS, true)).toEqual({
      kind: 'invalid',
      reason: 'missingPlanBlock'
    })
    expect(parseBotGroupOrchestrationPlan('```orca-plan\n{bad json\n```', WORKERS, true)).toEqual({
      kind: 'invalid',
      reason: 'invalidJson'
    })

    const mentionFallback = buildFallbackOrchestrationStages({
      replyText: 'Please have @Architect and @Reviewer investigate this.',
      group,
      coordinatorId: 'bot-lead',
      workers: WORKERS
    })
    expect(mentionFallback.stages).toHaveLength(1)
    expect(mentionFallback.stages[0].tasks.map((task) => task.botId)).toEqual([
      'bot-arch',
      'bot-rev'
    ])

    const sequentialFallback = buildFallbackOrchestrationStages({
      replyText: 'Let everyone look at this.',
      group,
      coordinatorId: 'bot-lead',
      workers: WORKERS
    })
    expect(sequentialFallback.stages).toHaveLength(3)
    expect(sequentialFallback.stages.map((stage) => stage.tasks[0].botId)).toEqual([
      'bot-arch',
      'bot-fe',
      'bot-rev'
    ])
  })

  it('builds sequential relay stages in member order', () => {
    const stages = buildSequentialOrchestrationStages(WORKERS)
    expect(stages.map((stage) => stage.tasks[0].botName)).toEqual([
      'Architect',
      'Frontend',
      'Reviewer'
    ])
  })
})

describe('shouldOrchestrateBotGroupPost', () => {
  const bots = [COORDINATOR, ...WORKERS]
  const members = bots.map((bot) => ({ botId: bot.id, sessionId: `s-${bot.id}` }))

  it('triggers when 2+ active local bots are targeted in coordinator/sequential mode, not for single bot or broadcast', () => {
    const group = {
      members,
      orchestration: { mode: 'coordinator' as const, synthesize: true }
    }
    expect(
      shouldOrchestrateBotGroupPost({
        hasCommand: false,
        group,
        bots,
        audience: bots.map((bot) => bot.id)
      })
    ).toBe(true)

    expect(
      shouldOrchestrateBotGroupPost({
        hasCommand: false,
        group,
        bots,
        audience: ['bot-arch', 'bot-fe']
      })
    ).toBe(true)

    expect(
      shouldOrchestrateBotGroupPost({
        hasCommand: false,
        group,
        bots,
        audience: ['bot-arch']
      })
    ).toBe(false)

    expect(
      shouldOrchestrateBotGroupPost({
        hasCommand: false,
        group,
        bots: bots.map((bot) => (bot.id === 'bot-fe' ? { ...bot, paused: true } : bot)),
        audience: ['bot-arch', 'bot-fe']
      })
    ).toBe(false)

    expect(
      shouldOrchestrateBotGroupPost({
        hasCommand: true,
        group,
        bots,
        audience: bots.map((bot) => bot.id)
      })
    ).toBe(false)

    expect(
      shouldOrchestrateBotGroupPost({
        hasCommand: false,
        group: { ...group, orchestration: { mode: 'broadcast' } },
        bots,
        audience: bots.map((bot) => bot.id)
      })
    ).toBe(false)
  })
})
