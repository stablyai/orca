import { expect, it } from 'vitest'
import type { AgentChildWorkView } from '../child-work/agent-status-child-work-view'
import type { AgentChildWorkWorkflowAgentState } from '../child-work/agent-status-child-work-workflow'
import { workflowRunFailureCount, workflowRunReason, workflowRunView } from './workflow-run-view'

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
          failed: states.filter((state) => state === 'failed').length,
          queued: states.filter((state) => state === 'queued').length
        },
        { index: 2, title: 'Beta', total: 0, done: 0, failed: 0, queued: 0 }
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

it('keeps sparse phases in host order and only groups agents without an index as unphased', () => {
  const input = view(live, [])
  const empty = { done: 0, failed: 0, queued: 0 }
  input.workflow = {
    phases: [
      { ...empty, index: 90, title: 'First', total: 2 },
      { ...empty, index: 4, title: 'Empty', total: 0 },
      { ...empty, index: 7, title: 'Last', total: 1 }
    ],
    agents: [7, 90, undefined, 6, 90].map((phaseIndex, index) => ({
      index,
      label: String(index),
      state: 'running',
      phaseIndex
    }))
  }
  const run = workflowRunView(input)!
  expect(
    run.phases.map(({ index, agents }) => [index, agents.map((agent) => agent.index)])
  ).toEqual([
    [90, [1, 4]],
    [4, []],
    [7, [0]],
    [null, [2]]
  ])
  expect(run.current).toMatchObject({ index: 7, position: 3, count: 3 })
})

it('reads each agent against how its run stands', () => {
  const open = ['done', 'queued', 'running', 'failed'] as const

  expect(read(live, [...open])).toEqual({
    run: 'running',
    counts: [1, 4, 1],
    phases: ['running', 'queued'],
    agents: ['a4:failed', 'a3:running', 'a2:queued', 'a1:done']
  })
  // The script threw: the CLI had already failed what was running; the queued one never ran.
  expect(read({ ...ended, outcome: 'failed' }, ['done', 'failed', 'queued'])).toEqual({
    run: 'failed',
    counts: [1, 3, 1],
    phases: ['failed', 'not-run'],
    agents: ['a2:failed', 'a3:not-run', 'a1:done']
  })
  // The real failure stays ahead of everything that never started.
  expect(
    read({ ...ended, outcome: 'failed' }, [...Array<'queued'>(7).fill('queued'), 'failed'])
  ).toMatchObject({
    counts: [0, 8, 1],
    agents: ['a8:failed', 'a1:not-run', 'a2:not-run', 'a3:not-run', 'a4:not-run']
  })
  // A completed run: only a started agent counts as failed.
  expect(read({ ...ended, outcome: 'succeeded' }, ['done', 'queued'])).toMatchObject({
    counts: [1, 2, 0],
    phases: ['done', 'not-run'],
    agents: ['a2:not-run', 'a1:done']
  })
  expect(read({ ...ended, outcome: 'failed' }, ['queued', 'queued'])).toMatchObject({
    counts: [0, 2, 0],
    phases: ['not-run', 'not-run']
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
  expect(many.phases[0].rest).toHaveLength(2)
})

it('reads a run its row cannot vouch for as unknown', () => {
  const run = workflowRunView(view(live, ['done', 'running', 'queued']), { unverifiable: true })!

  expect(run.state).toBe('unknown')
  expect(run.current).toBeUndefined()
  expect(run.phases[0].agents.map((agent) => agent.state)).toEqual(['unknown', 'unknown', 'done'])
})

it('counts from the host when the agent list is capped', () => {
  const capped = view({ ...ended, outcome: 'failed' }, ['failed'])
  capped.workflow = {
    phases: [{ index: 1, title: 'Alpha', total: 300, done: 100, failed: 1, queued: 150 }],
    agents: capped.workflow!.agents,
    unphased: { total: 250, done: 200, failed: 0, queued: 50 }
  }
  const run = workflowRunView(capped)!

  expect([run.done, run.total, run.failed]).toEqual([300, 550, 50])
  expect(run.phases.map((phase) => [phase.index, phase.failed, phase.hidden])).toEqual([
    [1, 50, 299],
    [null, 0, 250]
  ])
})

it('names the last phase with an agent running, else the last one dispatched', () => {
  const open = view(live, ['done'])
  const phase = (index: number, done: number, queued: number, total: number) => ({
    index,
    title: `P${index}`,
    total,
    done,
    failed: 0,
    queued
  })
  const at = (phases: ReturnType<typeof phase>[]) => {
    open.workflow = { phases, agents: [] }
    return workflowRunView(open)!.current
  }

  expect(at([phase(1, 0, 0, 2), phase(2, 1, 1, 2), phase(3, 0, 0, 0)])).toMatchObject({
    position: 1,
    count: 3
  })
  expect(at([phase(1, 2, 0, 2), phase(2, 0, 1, 1), phase(3, 0, 0, 0)])).toMatchObject({
    position: 2,
    count: 3,
    title: 'P2',
    done: 0,
    total: 1
  })
  expect(at([])).toBeUndefined()
})

it('counts a run failure unless the user stopped it', () => {
  const count = (
    ending: Parameters<typeof view>[0],
    states: AgentChildWorkWorkflowAgentState[]
  ): number => workflowRunFailureCount(workflowRunView(view(ending, states))!)

  expect(count(live, ['failed', 'failed', 'running'])).toBe(2)
  expect(count({ ...ended, outcome: 'failed' }, ['done', 'queued'])).toBe(1)
  expect(count({ ...ended, outcome: 'cancelled' }, ['failed', 'failed'])).toBe(0)
})

it('reads what a stop ended as stopped, and a failure before it as failed', () => {
  const stopped = view({ ...ended, outcome: 'cancelled' }, ['done', 'failed', 'failed'])
  stopped.workflow!.agents[1].error = 'The example host refused the connection.'
  stopped.workflow!.agents[2].error = 'Stopped because the workflow was stopped'
  const run = workflowRunView(stopped)!
  expect([run.state, run.done, run.failed, run.phases[0].failed]).toEqual(['stopped', 1, 1, 1])
  expect(run.phases[0].agents.map(({ state, error }) => [state, error])).toEqual([
    ['failed', 'The example host refused the connection.'],
    ['stopped', undefined],
    ['done', undefined]
  ])
})

it('keeps only the message of a failed script', () => {
  expect(
    workflowRunReason(
      'Dynamic workflow "Broken links" failed: Error: The sample index is missing at <anonymous> (workflow.js:11:7) at <anonymous> (evalmachine.<anonymous>:1:42)'
    )
  ).toBe('The sample index is missing')
  expect(workflowRunReason('Look at step 2 (see notes)')).toBe('Look at step 2 (see notes)')
  expect(workflowRunReason('Error: ')).toBe('Error: ')
})
