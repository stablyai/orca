import { expect, it } from 'vitest'
import { getAgentSessionOptionCatalog } from '../agent-session-option-catalog'

it.each(['qoder', 'qoder-cn'] as const)('%s lists models through its own CLI', (agent) => {
  const catalog = getAgentSessionOptionCatalog(agent)
  expect(catalog?.listModels?.command).toBe(
    `${agent === 'qoder-cn' ? 'qoderclicn' : 'qodercli'} --list-models`
  )
})

it.each(['qoder', 'qoder-cn'] as const)('%s launches a listed key through --model', (agent) => {
  const catalog = getAgentSessionOptionCatalog(agent)
  expect(catalog?.modelApply.launchArgs?.('qwen3.8-max')).toEqual(['--model', 'qwen3.8-max'])
})
