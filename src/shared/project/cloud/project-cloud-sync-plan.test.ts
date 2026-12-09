import { describe, expect, it } from 'vitest'
import type { Project } from '../project-types'
import type { CloudSyncedState } from './project-cloud-sync-plan'
import { planCloudProjectSync, syncedStateOf } from './project-cloud-sync-plan'

const repos = [
  {
    id: 'repo-a',
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/web',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/web'
    }
  }
]
const cloudRepos = [
  { url: 'https://github.com/acme/web', fullName: 'acme/web', defaultBranch: null }
]

/** Desktop A, linked, with `synced` as what it last sent. */
function desktopA(config: Project['config'], synced?: CloudSyncedState): Project {
  return {
    id: 'p1',
    displayName: 'Web',
    badgeColor: '#000',
    sourceRepoIds: ['repo-a'],
    config,
    cloudTarget: {
      kind: 'orca-cloud',
      projectId: 'env_0123456789',
      machineSize: 'standard',
      secretProviderMode: 'cloud-vault',
      ...(synced ? { synced } : {})
    },
    createdAt: 1,
    updatedAt: 1
  }
}

function remote(
  envVars: Record<string, string>,
  secrets: { name: string; stage: 'build' | 'runtime' | 'both' }[] = []
) {
  return { repos: cloudRepos, envVars, secrets, revision: 5 }
}

const base: CloudSyncedState = { envVars: { FOO: '1', BAR: 'a' }, secrets: { S: 'runtime' } }
const unchanged: Project['config'] = {
  envVars: { FOO: '1', BAR: 'a' },
  secretDeclarations: [{ name: 'S', description: 'kept locally' }]
}

describe('planCloudProjectSync', () => {
  it('takes another admin’s delete instead of resurrecting the name', () => {
    const plan = planCloudProjectSync(
      desktopA(unchanged, base),
      repos,
      remote({ BAR: 'a' }, [{ name: 'S', stage: 'runtime' }])
    )
    expect(plan.ok && plan.adopted?.envVars).toEqual({ BAR: 'a' })
    expect(plan.ok && plan.patch).toBeNull()
  })

  it('takes another admin’s value and stage edits', () => {
    const plan = planCloudProjectSync(
      desktopA(unchanged, base),
      repos,
      remote({ FOO: '1', BAR: 'b' }, [{ name: 'S', stage: 'both' }])
    )
    expect(plan.ok && plan.adopted).toEqual({
      envVars: { FOO: '1', BAR: 'b' },
      secretDeclarations: [{ name: 'S', description: 'kept locally', stage: 'both' }]
    })
    expect(plan.ok && plan.patch).toBeNull()
  })

  it('lets this desktop win when both edited the same name', () => {
    const plan = planCloudProjectSync(
      desktopA({ ...unchanged, envVars: { FOO: '1', BAR: 'mine' } }, base),
      repos,
      remote({ FOO: '1', BAR: 'theirs' }, [{ name: 'S', stage: 'runtime' }])
    )
    expect(plan.ok && plan.adopted).toBeNull()
    expect(plan.ok && plan.patch).toEqual({
      envVars: { FOO: '1', BAR: 'mine' },
      expectedRevision: 5
    })
  })

  it('removes a name this desktop deleted, and keeps names another desktop added', () => {
    const plan = planCloudProjectSync(
      desktopA({ envVars: { BAR: 'a' }, secretDeclarations: [] }, base),
      repos,
      remote({ FOO: '1', BAR: 'a', NEW: 'b' }, [
        { name: 'S', stage: 'runtime' },
        { name: 'T', stage: 'build' }
      ])
    )
    expect(plan.ok && plan.adopted).toEqual({
      envVars: { BAR: 'a', NEW: 'b' },
      secretDeclarations: [{ name: 'T', stage: 'build' }]
    })
    expect(plan.ok && plan.patch).toEqual({
      envVars: { BAR: 'a', NEW: 'b' },
      secrets: [{ name: 'T', stage: 'build' }],
      expectedRevision: 5
    })
    expect(plan.ok && syncedStateOf(plan.desired)).toEqual({
      envVars: { BAR: 'a', NEW: 'b' },
      secrets: { T: 'build' }
    })
  })
})
