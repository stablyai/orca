import { describe, expect, it } from 'vitest'
import * as z from 'zod'
import * as delegation from './bot-delegation-wire'
import * as agentLogin from './cloud-bots-agent-login-wire'
import * as inspect from './cloud-bots-inspect-wire'
import * as board from './cloud-bots-board-wire'
import * as merge from './cloud-bots-merge-wire'
import * as memory from './cloud-bots-memory-wire'
import * as exportWire from './cloud-bots-export-wire'
import * as artifactWire from './cloud-bots-artifact-wire'
import * as handback from './cloud-bots-handback-wire'
import * as slack from './cloud-bots-slack-wire'
import * as errors from './cloud-bots-errors'
import * as runWire from './cloud-bots-run-wire'
import * as schedule from './cloud-bots-schedule-wire'
import * as conversation from './cloud-bots-conversation-wire'
import * as policy from './cloud-bots-policy-wire'
import * as wire from './cloud-bots-wire'
import { CLOUD_BOTS_WIRE_FIXTURES } from './cloud-bots-wire-fixtures'

const modules = {
  wire,
  policy,
  agentLogin,
  inspect,
  board,
  merge,
  memory,
  exportWire,
  artifactWire,
  handback,
  slack,
  conversation,
  runWire,
  schedule,
  errors,
  delegation
}
const isSchema = (value: unknown): value is z.ZodType => value instanceof z.ZodType

// Every exported request, response and query schema, by export name.
const routeSchemas = new Map<string, z.ZodType>()
for (const mod of Object.values(modules)) {
  for (const [name, value] of Object.entries(mod)) {
    if (isSchema(value) && /(Request|Response|Query|Body|RunDetail|RunBoard)$/.test(name)) {
      routeSchemas.set(name, value)
    }
  }
}

describe('cloud bots wire fixtures', () => {
  it('cover every request, response and query schema', () => {
    const missing = [...routeSchemas.keys()].filter((name) => !(name in CLOUD_BOTS_WIRE_FIXTURES))
    expect(missing).toEqual([])
  })

  it('name only exported schemas', () => {
    const unknown = Object.keys(CLOUD_BOTS_WIRE_FIXTURES).filter((name) => !routeSchemas.has(name))
    expect(unknown).toEqual([])
  })

  for (const [name, samples] of Object.entries(CLOUD_BOTS_WIRE_FIXTURES)) {
    it(`${name} parses and round-trips unchanged`, () => {
      const schema = routeSchemas.get(name)!
      expect(samples.length).toBeGreaterThan(0)
      for (const sample of samples) {
        const parsed = schema.safeParse(sample)
        expect(parsed.error?.issues).toBeUndefined()
        expect(parsed.data).toEqual(sample)
        expect(schema.parse(JSON.parse(JSON.stringify(parsed.data)))).toEqual(sample)
      }
    })
  }
})

describe('cloud bots wire versioning rules', () => {
  const Sample = z.record(z.string(), z.unknown())
  const create = Sample.parse(CLOUD_BOTS_WIRE_FIXTURES.CreateBotRequest?.[0])
  const detail = Sample.parse(CLOUD_BOTS_WIRE_FIXTURES.RunDetail?.[0])

  it('requests are strict and require v: 1', () => {
    expect(wire.CreateBotRequest.safeParse({ ...create, extra: true }).success).toBe(false)
    expect(wire.CreateBotRequest.safeParse({ ...create, v: 2 }).success).toBe(false)
    const { v: _v, ...noVersion } = create
    expect(wire.CreateBotRequest.safeParse(noVersion).success).toBe(false)
    const { requestId: _r, ...noRequestId } = create
    expect(wire.CreateBotRequest.safeParse(noRequestId).success).toBe(false)
  })

  it('responses keep unknown fields and read unknown enum values as unknown', () => {
    const parsed = runWire.RunDetail.parse({
      ...detail,
      phase: 'a_future_phase',
      waitReason: 'a_future_reason',
      futureField: { x: 1 },
      me: { capabilities: ['inspect', 'a_future_capability'] }
    })
    expect(parsed.phase).toBe('unknown')
    expect(parsed.waitReason).toBe('unknown')
    expect(Object.entries(parsed)).toContainEqual(['futureField', { x: 1 }])
    expect(parsed.me.capabilities).toEqual(['inspect', 'unknown'])
  })

  it('wait reasons: every named reason, task lists and every publish_<code> parse as themselves', () => {
    const parse = (waitReason: string) => runWire.WaitReason.parse(waitReason)
    for (const reason of runWire.WAIT_REASONS) {
      expect(parse(reason)).toBe(reason)
    }
    for (const code of runWire.PUBLISH_WAIT_CODES) {
      expect(parse(`publish_${code}`)).toBe(`publish_${code}`)
    }
    // A closed set: the connector writes any other Sandbox Control code as publish_refused.
    expect(parse('publish_ref_unreachable')).toBe('unknown')
    expect(parse('task:api')).toBe('task:api')
    expect(parse('task:api,ui-2')).toBe('task:api,ui-2')
    for (const bad of ['publish_', 'publish_Bad', 'task:', 'task:API', 'checks ', 'merge_maybe']) {
      expect(parse(bad)).toBe('unknown')
    }
  })

  it('policy budgets default and cap from the shared constants', () => {
    const budgets = policy.PolicyBudgets.parse({ runMaxComputeMin: 60 })
    expect(budgets.maxConcurrentWorkers).toBe(policy.POLICY_BUDGET_DEFAULTS.maxConcurrentWorkers)
    expect(budgets.maxTasksPerRun).toBe(policy.POLICY_BUDGET_DEFAULTS.maxTasksPerRun)
    expect(
      policy.PolicyBudgets.safeParse({
        runMaxComputeMin: 60,
        maxConcurrentWorkers: policy.POLICY_BUDGET_MAXIMA.maxConcurrentWorkers + 1
      }).success
    ).toBe(false)
  })

  it('error codes all have a status', () => {
    for (const code of errors.CLOUD_BOTS_ERROR_CODES) {
      expect(errors.CLOUD_BOTS_ERROR_STATUS[code]).toBeGreaterThanOrEqual(400)
    }
  })

  it('ids carry their DESIGN 2.1 prefix', () => {
    expect(wire.BotView.shape.botId.safeParse('cb_0123456789abcdef01234567').success).toBe(true)
    expect(wire.BotView.shape.botId.safeParse('cbr_0123456789abcdef01234567').success).toBe(false)
    expect(wire.BotView.shape.botId.safeParse('cb_0123456789ABCDEF01234567').success).toBe(false)
  })
})
