import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId } from '../execution-host/execution-host'
import { resolveJiraSourceHostId } from './jira-source-host'

const distroA = toRuntimeExecutionHostId('wsl:A')
const distroB = toRuntimeExecutionHostId('wsl:B')

describe('resolveJiraSourceHostId', () => {
  it('uses the selected group host over the workspace target host', () => {
    expect(
      resolveJiraSourceHostId({ workspaceHostId: distroA, group: { executionHostId: distroB } })
    ).toBe(distroB)
  })

  it('treats a selected group with no host as local, not the workspace target host', () => {
    expect(resolveJiraSourceHostId({ workspaceHostId: distroA, group: {} })).toBe(
      LOCAL_EXECUTION_HOST_ID
    )
  })

  it('maps an SSH group to local Jira credentials', () => {
    expect(
      resolveJiraSourceHostId({ workspaceHostId: distroA, group: { connectionId: 'box' } })
    ).toBe(LOCAL_EXECUTION_HOST_ID)
  })

  it('uses the workspace target host when no group is selected', () => {
    expect(resolveJiraSourceHostId({ workspaceHostId: distroA, group: null })).toBe(distroA)
    expect(resolveJiraSourceHostId({ workspaceHostId: null })).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(resolveJiraSourceHostId({ workspaceHostId: 'ssh:box' })).toBe(LOCAL_EXECUTION_HOST_ID)
  })
})
