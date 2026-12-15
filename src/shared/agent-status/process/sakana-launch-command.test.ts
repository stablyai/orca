import { expect, it } from 'vitest'
import { isHeadlessOneShotAgentCommand } from './agent-headless-command'

it('filters Sakana ACP and batch commands without matching option values or resumed sessions', () => {
  const headless = (...args: string[]) =>
    isHeadlessOneShotAgentCommand('sakana', ['sakana', ...args])
  expect(headless('--model', 'example', 'acp', '--stdio')).toBe(true)
  expect(headless('exec', 'prompt')).toBe(true)
  expect(headless('--prompt=example')).toBe(true)
  expect(headless('--model', 'acp')).toBe(false)
  expect(headless('resume', 'login')).toBe(false)
})
