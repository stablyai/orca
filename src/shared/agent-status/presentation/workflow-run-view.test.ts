import { expect, it } from 'vitest'
import type { AgentChildWorkView } from '../child-work/agent-status-child-work-view'
import type { AgentChildWorkWorkflowAgentState } from '../child-work/agent-status-child-work-workflow'
import { workflowRunView } from './workflow-run-view'

function view(
  ending: Pick<AgentChildWorkView, 'membership' | 'state' | 'outcome'>,
  states: AgentChildWorkWorkflowAgentState[]
): AgentChildWorkView {
  return {
    id: 'run',
    kind: 'workflow',
    firstObservedAt: 1,
    observedAt: 2,
    stoppable: false,
    invocation: { invocationId: 'spawn', generation: 1 },
    ...ending,
    workflow: {
      phases: [
        {
          index: 1,
          title: 'Alpha',
          total: states.length,
          done: states.filter((state) => state === 'done').length,
          failed: states.filter((state) => state === 'failed').length
        },
        { index: 2, title: 'Beta', total: 0, done: 0, failed: 0 }
      ],
      agents: states.map((state, index) => ({
        index: index + 1,
        label: `a${index + 1}`,
        phaseIndex: 1,
        state
      }))
    }
  }
}

function read(
  ending: Parameters<typeof view>[0],
  states: AgentChildWorkWorkflowAgentState[]
): unknown {
  const run = workflowRunView(view(ending, states))!
  return {
    run: run.state,
    counts: [run.done, run.total, run.failed],
    phases: run.phases.map((phase) => phase.state),
    agents: run.phases[0].agents.map((agent) => `${agent.label}:${agent.state}`)
  }
}

const live = { membership: 'live', state: 'working' } as const
const ended = { membership: 'settled', state: 'done' } as const

it('reads each agent against how its run stands', () => {
  const open = ['done', 'queued', 'running', 'failed'] as const

  expect(read(live, [...open])).toEqual({
    run: 'running',
    counts: [1, 4, 1],
    phases: ['failed', 'queued'],
    agents: ['a4:failed', 'a3:running', 'a2:queued', 'a1:done']
  })
  // The CLI had already failed what was running when the script threw; the queued one fails with it.
  expect(read({ ...ended, outcome: 'failed' }, ['done', 'failed', 'queued'])).toEqual({
    run: 'failed',
    counts: [1, 3, 2],
    phases: ['failed', 'not-run'],
    agents: ['a2:failed', 'a3:failed', 'a1:done']
  })
  // A stop: the CLI marks running agents failed, and the queued one never ran.
  expect(read({ ...ended, outcome: 'cancelled' }, ['failed', 'queued', 'done'])).toEqual({
    run: 'stopped',
    counts: [1, 3, 1],
    phases: ['failed', 'not-run'],
    agents: ['a1:failed', 'a2:stopped', 'a3:done']
  })
  expect(read({ ...ended, outcome: 'cancelled' }, ['done', 'queued'])).toMatchObject({
    phases: ['stopped', 'not-run']
  })
  expect(read({ ...ended, outcome: 'unknown' }, ['done', 'running'])).toEqual({
    run: 'unknown',
    counts: [1, 2, 0],
    phases: ['unknown', 'not-run'],
    agents: ['a2:unknown', 'a1:done']
  })
  expect(read({ membership: 'live', state: 'unverifiable' }, ['running'])).toMatchObject({
    run: 'unknown'
  })
  expect(read({ ...ended, outcome: 'succeeded' }, ['done', 'failed'])).toEqual({
    run: 'done',
    counts: [1, 2, 1],
    phases: ['failed', 'not-run'],
    agents: ['a2:failed', 'a1:done']
  })
  expect(read({ ...ended, outcome: 'succeeded' }, ['done', 'running'])).toMatchObject({
    counts: [1, 2, 1],
    agents: ['a2:failed', 'a1:done']
  })

  const many = workflowRunView(view(live, Array<'done'>(7).fill('done')))!
  expect(many.phases[0]).toMatchObject({ hidden: 2, autoOpen: false, state: 'done' })
})
