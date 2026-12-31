import type { LabAction } from './lab-script.ts'
import { PLAN, TOTAL_AFTER, TOTAL_BEFORE } from './lab-texts.ts'

export const LAB_SESSION_ACTIONS: readonly LabAction[] = [
  {
    id: 'approve-command',
    label: 'Approve a command',
    group: 'Waiting on you',
    prompt: 'Delete the old build.',
    run: async (turn) => {
      const allowed = await turn.approve(
        { tool: 'command', command: 'rm -rf dist', description: 'Delete the old build' },
        { ms: 1200, output: '' }
      )
      await turn.say(allowed ? 'The old build is gone.' : 'I left the old build alone.')
    }
  },
  {
    id: 'approve-edit',
    label: 'Approve an edit',
    group: 'Waiting on you',
    prompt: 'Round the total, but ask me first.',
    run: async (turn) => {
      const allowed = await turn.approve(
        {
          tool: 'edit',
          path: `${turn.workspace}/src/orders/total.ts`,
          before: TOTAL_BEFORE,
          after: TOTAL_AFTER
        },
        { ms: 900, output: 'The file has been updated.' }
      )
      await turn.say(allowed ? 'The total is rounded now.' : 'I did not change the file.')
    }
  },
  {
    id: 'question',
    label: 'One question',
    group: 'Waiting on you',
    prompt: 'Set up rounding.',
    run: async (turn) => {
      const answer = await turn.ask([
        {
          title: 'Rounding',
          question: 'Which rounding should totals use?',
          options: [
            { label: 'Half up', description: 'What most receipts use', preview: '2.345 → 2.35' },
            {
              label: 'Half to even',
              description: 'What accounting tools use',
              preview: '2.345 → 2.34'
            },
            { label: 'Down', description: 'Never charge an extra cent', preview: '2.349 → 2.34' }
          ]
        }
      ])
      await turn.say(`Your answer: ${answer}.`)
    }
  },
  {
    id: 'questions',
    label: 'Several questions',
    group: 'Waiting on you',
    prompt: 'Plan the release with me.',
    run: async (turn) => {
      const answer = await turn.ask([
        {
          title: 'Channel',
          question: 'Where should this ship first?',
          options: [
            { label: 'Beta', description: 'A few hundred people' },
            { label: 'Everyone', description: 'All accounts at once' }
          ]
        },
        {
          title: 'Checks',
          question: 'Which checks should block it?',
          multiple: true,
          options: [
            { label: 'Unit tests', description: 'About two minutes' },
            { label: 'End-to-end tests', description: 'About twenty minutes' },
            { label: 'Manual pass', description: 'Someone clicks through it' }
          ]
        }
      ])
      await turn.say(`Your answers: ${answer}.`)
    }
  },
  {
    id: 'plan-approval',
    label: 'Propose a plan',
    group: 'Waiting on you',
    agents: ['claude', 'grok'],
    prompt: 'Plan the rounding fix.',
    run: async (turn) => {
      const approved = await turn.proposePlan(PLAN)
      await turn.say(approved ? 'Starting on the plan.' : 'I will wait for changes to the plan.')
    }
  },
  {
    id: 'retry',
    label: 'Provider retries',
    group: 'Trouble',
    agents: ['claude', 'codex'],
    prompt: 'Try again.',
    run: async (turn) => {
      await turn.retry(3)
      await turn.say('That worked after a few retries.')
    }
  },
  {
    id: 'fail-overloaded',
    label: 'Overloaded',
    group: 'Trouble',
    prompt: 'Summarise the repo.',
    run: (turn) => turn.fail('overloaded')
  },
  {
    id: 'fail-network',
    label: 'Connection lost',
    group: 'Trouble',
    prompt: 'Summarise the tests.',
    run: (turn) => turn.fail('network')
  },
  {
    id: 'fail-usage-limit',
    label: 'Usage limit',
    group: 'Trouble',
    prompt: 'Keep going.',
    run: (turn) => turn.fail('usage-limit')
  },
  {
    id: 'fail-signed-out',
    label: 'Signed out',
    group: 'Trouble',
    prompt: 'Are you there?',
    run: (turn) => turn.fail('signed-out')
  },
  {
    id: 'fail-context-full',
    label: 'Context full',
    group: 'Trouble',
    prompt: 'Read the whole repo.',
    run: (turn) => turn.fail('context-full')
  },
  {
    id: 'crash',
    label: 'Agent crashes',
    group: 'Trouble',
    prompt: 'Run the risky script.',
    run: async (turn) => {
      await turn.say('Running the script now.')
      void turn.tool({ tool: 'command', command: './scripts/risky.sh' }, { ms: 60_000 })
      await turn.wait(2000)
      await turn.crash()
    }
  },
  {
    id: 'compact',
    label: 'Compact context',
    group: 'Session',
    agents: ['claude', 'codex'],
    prompt: 'Keep working on the refactor.',
    run: async (turn) => {
      await turn.compact()
      await turn.say('Carrying on with a shorter history.')
    }
  },
  {
    id: 'context-high',
    label: 'Context 92% used',
    group: 'Session',
    prompt: 'How much context is left?',
    run: async (turn) => {
      await turn.contextUsed(92)
      await turn.say('Not much. Consider compacting soon.')
    }
  },
  {
    id: 'goal',
    label: 'Set a goal',
    group: 'Session',
    prompt: 'Work until every total is rounded.',
    run: async (turn) => {
      await turn.goal('Every order total is rounded to cents')
      await turn.say('I will keep going until that is true.')
      // Claude's goal is met when its turn ends, so leave time to see it.
      await turn.wait(5000)
    }
  },
  {
    id: 'goal-clear',
    label: 'Clear the goal',
    group: 'Session',
    prompt: 'Forget the goal.',
    run: async (turn) => {
      await turn.goal(null)
      await turn.say('The goal is cleared.')
    }
  }
]
