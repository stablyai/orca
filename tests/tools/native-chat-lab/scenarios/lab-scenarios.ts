import { LAB_ACTIONS } from './lab-actions.ts'
import { subagentReply } from './lab-task-actions.ts'
import type { LabReply, LabScenario } from './lab-script.ts'
import {
  FAILED_OUTPUT,
  LONG_REPLY,
  MEDIUM_REPLY,
  RICH_REPLY,
  SHORT_REPLY,
  TEST_OUTPUT,
  THOUGHT,
  TOTAL_AFTER,
  TOTAL_BEFORE
} from './lab-texts.ts'

function action(id: string): LabReply {
  const found = LAB_ACTIONS.find((entry) => entry.id === id)
  if (!found) {
    throw new Error(`No action is called "${id}".`)
  }
  return found.run
}

/** A turn like most real ones: a thought, some tools, an edit and a summary. */
const workingTurn: LabReply = async (turn) => {
  await turn.think(THOUGHT)
  await turn.say('I will start with the function itself.')
  await turn.tool(
    { tool: 'read', path: `${turn.workspace}/src/orders/total.ts` },
    { output: TOTAL_BEFORE }
  )
  await turn.tool({ tool: 'search', pattern: 'orderTotal' }, { output: 'src/server.ts:4' })
  await turn.tool(
    { tool: 'command', command: 'pnpm test' },
    { output: FAILED_OUTPUT, fails: true, exitCode: 1 }
  )
  await turn.say('The failure is a rounding problem, so I will round once at the end.')
  await turn.tool(
    {
      tool: 'edit',
      path: `${turn.workspace}/src/orders/total.ts`,
      before: TOTAL_BEFORE,
      after: TOTAL_AFTER
    },
    { output: 'The file has been updated.' }
  )
  await turn.tool({ tool: 'command', command: 'pnpm test' }, { output: TEST_OUTPUT })
  await turn.say(SHORT_REPLY)
}

const COMMANDS: readonly { description: string; ms: number; pause: number }[] = [
  {
    description: 'Check workflow runs, release assets and local daemon processes',
    ms: 1000,
    pause: 1700
  },
  { description: 'Read the rest of the dashboard doc and rollout history', ms: 900, pause: 1500 },
  { description: 'Inspect local AOT runtime state and policy delivery', ms: 2600, pause: 60 },
  { description: 'List the packaged app resources', ms: 500, pause: 60 },
  { description: 'Compare the two builds', ms: 100, pause: 700 },
  { description: 'Read the daemon log', ms: 1200, pause: 1200 }
]

/** Commands with a pause between them, long and short, as an agent looking into something makes. */
const commandsReply =
  (commands: typeof COMMANDS): LabReply =>
  async (turn) => {
    for (const { description, ms, pause } of commands) {
      await turn.tool({ tool: 'command', command: 'pnpm test', description }, { ms, output: 'ok' })
      await turn.wait(pause)
    }
    await turn.say(SHORT_REPLY)
  }
const commandRun = commandsReply(COMMANDS)

/** Calls and pauses as one real turn timed them; most pauses are longer than the call before. */
const REAL_PACE: readonly { description: string; ms: number; pause: number }[] = [
  { description: 'Check the release workflow runs', ms: 284, pause: 353 },
  { description: 'List the published release assets', ms: 107, pause: 10_633 },
  { description: 'Read the rollout history for this build', ms: 248, pause: 2201 },
  { description: 'Inspect the local runtime state', ms: 146, pause: 4928 },
  { description: 'Compare the packaged app resources', ms: 541, pause: 5017 },
  { description: 'Find the daemon processes', ms: 211, pause: 2821 },
  { description: 'Read the last lines of the daemon log', ms: 169, pause: 6910 },
  { description: 'Run the packaged smoke test', ms: 7757, pause: 3238 },
  { description: 'Check that no test process is left', ms: 311, pause: 1500 }
]

/** The same with streamed thoughts in its pauses, as most agents send. */
const thoughtRun: LabReply = async (turn) => {
  for (const { description, ms } of COMMANDS.slice(0, 3)) {
    await turn.tool({ tool: 'command', command: 'pnpm test', description }, { ms, output: 'ok' })
    await turn.think(`${THOUGHT}\n\n`.repeat(5))
  }
  await turn.say(SHORT_REPLY)
}

const HISTORY: readonly { text: string; reply: LabReply }[] = [
  { text: 'The order total shows too many decimals. Can you fix it?', reply: workingTurn },
  { text: 'Why did it happen?', reply: (turn) => turn.say(MEDIUM_REPLY) },
  { text: 'Explain the flush handler too.', reply: (turn) => turn.say(LONG_REPLY) },
  {
    text: 'Find every caller of orderTotal, and tell me which of them print the value directly, because those are the ones customers see.',
    reply: async (turn) => {
      await action('explore')(turn)
      await turn.say('Only `src/server.ts` returns it to customers.')
    }
  },
  { text: 'Thanks!', reply: (turn) => turn.say('You are welcome.') }
]

function historyScenario(turns: number): LabScenario['play'] {
  return (chat) =>
    chat.instantly(async () => {
      for (let index = 0; index < turns; index += 1) {
        const { text, reply } = HISTORY[index % HISTORY.length]!
        await chat.user(turns > HISTORY.length ? `(${index + 1}) ${text}` : text, reply)
      }
    })
}

export const LAB_SCENARIOS: readonly LabScenario[] = [
  { id: 'empty', label: 'Empty', description: 'A new chat', play: async () => {} },
  {
    id: 'short',
    label: 'Short',
    description: 'One question and answer',
    play: (chat) =>
      chat.instantly(() => chat.user('Is the rounding fixed?', (turn) => turn.say(SHORT_REPLY)))
  },
  {
    id: 'long',
    label: 'Long',
    description: '10 turns with tools and edits',
    play: historyScenario(10)
  },
  {
    id: 'very-long',
    label: 'Very long',
    description: '150 turns, for scrolling and paging',
    play: historyScenario(150)
  },
  {
    id: 'images',
    label: 'Images',
    description: 'Sent images and images in a reply',
    play: (chat) =>
      chat.instantly(async () => {
        await chat.user('What is in this one?', (turn) => turn.say('A gradient with a grid.'), {
          images: ['images/square.png']
        })
        await chat.user('Compare these.', action('image-reply'), {
          images: ['images/wide.png', 'images/tall.png', 'images/small.png']
        })
      })
  },
  {
    id: 'rich',
    label: 'Rich content',
    description: 'Markdown, code, diffs, tables, math',
    play: (chat) =>
      chat.instantly(async () => {
        await chat.user('Summarise the change with code and a table.', (turn) =>
          turn.say(RICH_REPLY)
        )
        await chat.user('Make the change.', workingTurn)
      })
  },
  {
    id: 'live-turn',
    label: 'Live turn',
    description: 'A whole turn at normal speed',
    play: (chat) =>
      chat.user('The order total shows too many decimals. Can you fix it?', workingTurn)
  },
  {
    id: 'command-run',
    label: 'Commands and pauses',
    description: 'Short commands with thinking between them',
    play: (chat) => chat.user('Is the new build working?', commandRun)
  },
  {
    id: 'real-pace',
    label: 'Commands at a real pace',
    description: 'One real turn, timed as it ran',
    play: (chat) => chat.user('Is the new build working?', commandsReply(REAL_PACE))
  },
  {
    id: 'thought-run',
    label: 'Commands and thoughts',
    description: 'Commands with streamed thoughts between them',
    play: (chat) => chat.user('Is the new build working?', thoughtRun)
  },
  {
    id: 'long-command-run',
    label: 'Commands in a long chat',
    description: 'The same at the end of a full chat',
    play: async (chat) => {
      await historyScenario(10)(chat)
      await chat.user('Is the new build working?', commandRun)
    }
  },
  {
    id: 'everything',
    label: 'Everything at once',
    description: 'Sub-agents, background tasks and a running command',
    play: (chat) =>
      chat.user('Split the work up and keep going.', async (turn) => {
        await turn.plan([
          { text: 'Start the dev server', status: 'done' },
          { text: 'Check the callers', status: 'running' },
          { text: 'Round the total', status: 'pending' }
        ])
        await turn.background({
          command: 'pnpm dev --port 5173',
          description: 'Dev server',
          ms: 600_000,
          output: '  Local: http://localhost:5173/\n'
        })
        await turn.say('The server is up. I am splitting the rest.')
        await Promise.all([
          subagentReply({ name: 'Check the callers', ms: 60_000 })(turn),
          subagentReply({ name: 'Review the tests', ms: 75_000 })(turn),
          turn.tool(
            { tool: 'command', command: 'pnpm test --watch' },
            { ms: 90_000, output: TEST_OUTPUT, stream: true }
          )
        ])
        await turn.say(SHORT_REPLY)
      })
  },
  {
    id: 'waiting',
    label: 'Waiting on you',
    description: 'Stops at a command to approve',
    play: (chat) => chat.user('Delete the old build.', action('approve-command'))
  },
  {
    id: 'queued',
    label: 'Queued messages',
    description: 'Two more messages while a turn runs',
    play: async (chat) => {
      const first = chat.user('Run the tests.', (turn) =>
        turn.tool({ tool: 'command', command: 'pnpm test' }, { ms: 20_000, output: TEST_OUTPUT })
      )
      await chat.wait(2500)
      const more = ['Then round the total.', 'And add a test for it.'].map((text) =>
        chat.user(text, action('short-reply'))
      )
      await Promise.all([first, ...more])
    }
  },
  {
    id: 'idle-background',
    label: 'Idle, work running',
    description: 'The turn ends, two tasks keep running',
    play: (chat) =>
      chat.user('Start the server and review the tests in the background.', async (turn) => {
        await action('dev-server')(turn)
        await subagentReply({ name: 'Review the tests', ms: 40_000, background: true })(turn)
      })
  },
  {
    id: 'trouble',
    label: 'Trouble',
    description: 'Retries, then a usage limit',
    agents: ['claude', 'codex'],
    play: (chat) =>
      chat.user('Keep going.', async (turn) => {
        await turn.retry(2)
        await turn.fail('usage-limit')
      })
  }
]
