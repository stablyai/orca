import { describe, expect, it } from 'vitest'
import { repoUpdateForRuntimeRpc } from './repo-update-params'

describe('repoUpdateForRuntimeRpc', () => {
  it('sends null for a cleared base branch so JSON does not drop the clear', () => {
    const converted = repoUpdateForRuntimeRpc({ worktreeBaseRef: undefined })

    expect(converted).toEqual({ worktreeBaseRef: null })
    expect(JSON.parse(JSON.stringify(converted))).toEqual({ worktreeBaseRef: null })
  })

  it('still sends null for a cleared worktree location', () => {
    expect(repoUpdateForRuntimeRpc({ worktreeBasePath: undefined })).toEqual({
      worktreeBasePath: null
    })
  })

  it('leaves set values and absent keys untouched', () => {
    expect(repoUpdateForRuntimeRpc({ worktreeBaseRef: 'origin/develop' })).toEqual({
      worktreeBaseRef: 'origin/develop'
    })
    expect(repoUpdateForRuntimeRpc({ displayName: 'widgets' })).toEqual({
      displayName: 'widgets'
    })
  })
})
