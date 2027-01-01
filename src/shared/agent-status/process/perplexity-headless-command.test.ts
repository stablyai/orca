import { expect, it } from 'vitest'
import { recognizeAgentProcessFromCommandLine } from './agent-process-recognition'

it.each([
  ['perplexity computer', 'perplexity'],
  ['perplexity computer -p "fix the retry"', 'perplexity'],
  ['perplexity computer --prompt "fix the retry"', 'perplexity'],
  ['perplexity computer --prompt fix the retry', 'perplexity'],
  ['perplexity computer -p exec the plan --model sonar', 'perplexity'],
  ['perplexity computer --cwd /Users/me/my project', 'perplexity'],
  ['perplexity computer --cwd=/Users/me/my project --plain', 'perplexity'],
  ['perplexity computer --model sonar --effort high', 'perplexity'],
  ['perplexity computer --plain', 'perplexity'],
  ['perplexity computer --resume last', 'perplexity'],
  ['/Users/me/.local/bin/perplexity computer', 'perplexity'],
  ['perplexity', null],
  ['perplexity login', null],
  ['perplexity connect --name build', null],
  ['perplexity doctor', null],
  ['perplexity computer exec "summarize the repo"', null],
  ['perplexity computer exec --prompt fix the retry', null],
  ['perplexity computer acp --stdio', null],
  ['perplexity computer --model sonar exec summarize', null],
  ['perplexity computer session list', null],
  ['perplexity computer --json', null],
  ['perplexity computer --non-interactive -p "once"', null],
  ['perplexity computer --help', null],
  ['perplexity --version', null]
])(
  'treats only an interactive Perplexity Computer session as the agent in %s',
  (commandLine, agent) => {
    expect(recognizeAgentProcessFromCommandLine(commandLine)?.agent ?? null).toBe(agent)
  }
)
