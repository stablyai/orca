import type { LabAction } from './lab-script.ts'
import {
  FAILED_OUTPUT,
  LONG_OUTPUT,
  ROUNDING_TEST,
  TEST_OUTPUT,
  TOTAL_AFTER,
  TOTAL_BEFORE
} from './lab-texts.ts'

export const LAB_TOOL_ACTIONS: readonly LabAction[] = [
  {
    id: 'command',
    label: 'Succeeds',
    group: 'Commands',
    prompt: 'Run the tests.',
    run: (turn) =>
      turn.tool(
        { tool: 'command', command: 'pnpm test', description: 'Run the test suite' },
        { ms: 5000, output: TEST_OUTPUT, stream: true }
      )
  },
  {
    id: 'command-fails',
    label: 'Fails',
    group: 'Commands',
    prompt: 'Run the rounding test.',
    run: (turn) =>
      turn.tool(
        {
          tool: 'command',
          command: 'pnpm test tests/total.test.ts',
          description: 'Run one test file'
        },
        { ms: 3000, output: FAILED_OUTPUT, fails: true, exitCode: 1 }
      )
  },
  {
    id: 'command-long-output',
    label: 'Long output',
    group: 'Commands',
    prompt: 'Build everything.',
    run: (turn) =>
      turn.tool(
        { tool: 'command', command: 'pnpm build --verbose', description: 'Build the project' },
        { ms: 6000, output: LONG_OUTPUT, stream: true }
      )
  },
  {
    id: 'commands-parallel',
    label: 'Three at once',
    group: 'Commands',
    prompt: 'Lint, typecheck and test.',
    run: async (turn) => {
      await Promise.all([
        turn.tool(
          { tool: 'command', command: 'pnpm lint' },
          { ms: 2500, output: 'No problems.\n' }
        ),
        turn.tool(
          { tool: 'command', command: 'pnpm typecheck' },
          { ms: 4500, output: 'No errors.\n' }
        ),
        turn.tool({ tool: 'command', command: 'pnpm test' }, { ms: 6500, output: TEST_OUTPUT })
      ])
    }
  },
  {
    id: 'edit',
    label: 'Edit a file',
    group: 'Files and tools',
    prompt: 'Round the total.',
    run: (turn) =>
      turn.tool(
        {
          tool: 'edit',
          path: `${turn.workspace}/src/orders/total.ts`,
          before: TOTAL_BEFORE,
          after: TOTAL_AFTER
        },
        { ms: 1200, output: 'The file has been updated.' }
      )
  },
  {
    id: 'create',
    label: 'Create a file',
    group: 'Files and tools',
    prompt: 'Add a rounding test.',
    run: (turn) =>
      turn.tool(
        {
          tool: 'create',
          path: `${turn.workspace}/tests/rounding.test.ts`,
          content: ROUNDING_TEST
        },
        { ms: 1200, output: 'File created successfully.' }
      )
  },
  {
    id: 'explore',
    label: 'Read and search',
    group: 'Files and tools',
    prompt: 'Find every caller of orderTotal.',
    run: async (turn) => {
      await turn.tool(
        { tool: 'search', pattern: 'orderTotal' },
        { ms: 900, output: 'src/server.ts:4' }
      )
      await Promise.all(
        ['src/server.ts', 'src/orders/total.ts', 'src/orders/discount.ts'].map((file, index) =>
          turn.tool(
            { tool: 'read', path: `${turn.workspace}/${file}` },
            { ms: 700 + index * 600, output: TOTAL_BEFORE }
          )
        )
      )
    }
  },
  {
    id: 'web-search',
    label: 'Web search',
    group: 'Files and tools',
    prompt: 'Look up how others round currency.',
    run: (turn) =>
      turn.tool(
        { tool: 'web-search', query: 'round currency floating point' },
        { ms: 2500, output: 'Three results about rounding half to even.' }
      )
  },
  {
    id: 'mcp',
    label: 'MCP tool',
    group: 'Files and tools',
    prompt: 'Read the design note.',
    run: (turn) =>
      turn.tool(
        { tool: 'mcp', server: 'design-notes', name: 'get_note', input: { id: 'rounding' } },
        { ms: 2000, output: 'Round once, at the edge.' }
      )
  },
  {
    id: 'todo',
    label: 'Task list',
    group: 'Files and tools',
    prompt: 'Fix the rounding step by step.',
    run: async (turn) => {
      const steps = ['Reproduce the bug', 'Round the total', 'Add a test', 'Run the suite']
      for (let current = 0; current <= steps.length; current += 1) {
        await turn.plan(
          steps.map((text, index) => ({
            text,
            status: index < current ? 'done' : index === current ? 'running' : 'pending'
          }))
        )
        await turn.wait(2000)
      }
    }
  }
]
