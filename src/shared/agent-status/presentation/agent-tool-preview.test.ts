import { expect, it } from 'vitest'
import { agentToolPreviewInput } from './agent-tool-preview'

it('leaves launcher text in non-command input intact', () => {
  const toolInput = '"${ORCA_CLI_COMMAND:-orca}" orchestration check --wait'
  expect(agentToolPreviewInput({ toolName: 'Grep', toolInput }, false)).toBe(toolInput)
  expect(agentToolPreviewInput({ toolName: 'Bash', toolInput }, false)).toBe(
    'orca orchestration check --wait'
  )
})
