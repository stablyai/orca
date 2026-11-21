import { describe, expect, it } from 'vitest'
import { projectRootWorkspaceRemovalError } from './removal'

describe('project root workspace removal refusal', () => {
  it('names setup-delete and the host for both setup commands', () => {
    const hostId = 'ssh:host-1'
    const message = projectRootWorkspaceRemovalError(hostId).message
    expect(message.startsWith('Cannot delete the project root workspace')).toBe(true)
    expect(message).toContain(`orca project setup-delete --setup <setup-id> --host ${hostId}`)
    expect(message).toContain(`orca project setups --host ${hostId}`)
  })
})
