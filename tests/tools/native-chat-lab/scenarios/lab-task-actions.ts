import type { LabAction, LabReply, LabWorkerRun } from './lab-script.ts'
import { FAILED_OUTPUT, LONG_OUTPUT, TEST_OUTPUT } from './lab-texts.ts'

/** A sub-agent that reads, searches and runs a command, so its own transcript has something in it. */
export function subagentReply(run: Partial<LabWorkerRun> & { name: string }): LabReply {
  return (turn) =>
    turn.subagent(
      { prompt: `${run.name}. Report what you find in a few sentences.`, ms: 9000, ...run },
      async (worker) => {
        await worker.say('I will look at the callers first.')
        await worker.tool({ tool: 'read', path: `${turn.workspace}/src/server.ts` }, { ms: 1200 })
        await worker.tool(
          { tool: 'search', pattern: 'orderTotal' },
          { ms: 1500, output: 'src/server.ts:4' }
        )
        await worker.tool(
          { tool: 'command', command: 'pnpm test' },
          { ms: 3000, output: TEST_OUTPUT }
        )
        await worker.say('Nothing else depends on the unrounded value.')
      }
    )
}

export const LAB_TASK_ACTIONS: readonly LabAction[] = [
  {
    id: 'subagent',
    label: 'One',
    group: 'Sub-agents',
    prompt: 'Have a sub-agent check the callers.',
    run: subagentReply({ name: 'Check the callers' })
  },
  {
    id: 'subagents',
    label: 'Three at once',
    group: 'Sub-agents',
    prompt: 'Split this between three sub-agents.',
    run: async (turn) => {
      await Promise.all([
        subagentReply({ name: 'Check the callers', ms: 7000 })(turn),
        subagentReply({ name: 'Review the tests', ms: 10_000 })(turn),
        subagentReply({
          name: 'Search for float comparisons',
          ms: 8500,
          ends: 'failed',
          result: 'It ran out of turns before finishing.'
        })(turn)
      ])
    }
  },
  {
    id: 'subagent-fails',
    label: 'Fails',
    group: 'Sub-agents',
    prompt: 'Have a sub-agent profile the build.',
    run: subagentReply({
      name: 'Profile the build',
      ms: 5000,
      ends: 'failed',
      result: 'The profiler could not start.'
    })
  },
  {
    id: 'subagent-background',
    label: 'In background',
    group: 'Sub-agents',
    prompt: 'Review the tests in the background.',
    run: async (turn) => {
      await subagentReply({ name: 'Review the tests', ms: 14_000, background: true })(turn)
      await turn.say('It is running in the background. I will report back.')
    }
  },
  {
    id: 'background',
    label: 'Succeeds',
    group: 'Background tasks',
    prompt: 'Run the full build in the background.',
    run: async (turn) => {
      await turn.background({
        command: 'pnpm build --all',
        description: 'Full build',
        output: LONG_OUTPUT.slice(0, 1200)
      })
      await turn.say('The build is running in the background.')
    }
  },
  {
    id: 'background-fails',
    label: 'Fails',
    group: 'Background tasks',
    prompt: 'Run the slow tests in the background.',
    run: async (turn) => {
      await turn.background({
        command: 'pnpm test:slow',
        description: 'Slow tests',
        ms: 8000,
        ends: 'failed',
        output: FAILED_OUTPUT
      })
      await turn.say('The slow tests are running in the background.')
    }
  },
  {
    id: 'dev-server',
    label: 'Dev server',
    group: 'Background tasks',
    prompt: 'Start the dev server.',
    run: async (turn) => {
      await turn.background({
        command: 'pnpm dev --port 5173',
        description: 'Dev server',
        ms: 600_000,
        output: '  VITE ready in 312 ms\n  Local: http://localhost:5173/\n'
      })
      await turn.say('The dev server is up on port 5173.')
    }
  },
  {
    id: 'monitor',
    label: 'Monitor',
    group: 'Background tasks',
    agents: ['claude'],
    prompt: 'Watch the deploy.',
    run: async (turn) => {
      await turn.background({
        command: 'tail -f deploy.log',
        description: 'Watch the deploy',
        ms: 20_000,
        monitor: true
      })
      await turn.say('I am watching the deploy log.')
    }
  },
  {
    id: 'wake',
    label: 'Agent wakes itself',
    group: 'Background tasks',
    prompt: 'Check again later.',
    wakes: true,
    run: async (turn) => {
      await turn.wait(600)
      await turn.say('The deploy I was waiting for has finished.')
    }
  }
]
