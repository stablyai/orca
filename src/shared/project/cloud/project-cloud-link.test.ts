import { describe, expect, it } from 'vitest'
import type { Project } from '../project-types'
import {
  adoptCloudProjectConfig,
  cloudProjectPatch,
  desiredCloudProject,
  orcaCloudProjectRepos,
  planCloudProjectSync,
  syncedNamesOf
} from './project-cloud-link'

const repos = [
  {
    id: 'repo-a',
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/web',
      remoteName: 'origin',
      remoteUrl: 'git@github.com:Acme/web.git'
    }
  },
  {
    id: 'repo-b',
    gitRemoteIdentity: {
      canonicalKey: 'github.com/acme/api',
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/api'
    }
  }
]

function project(config: Project['config'], sourceRepoIds = ['repo-a']): Project {
  return {
    id: 'p1',
    displayName: 'Web',
    badgeColor: '#000',
    sourceRepoIds,
    config,
    createdAt: 1,
    updatedAt: 1
  }
}

describe('desiredCloudProject', () => {
  it('sends declarations as {name, stage} only and keeps refused variables local', () => {
    const result = desiredCloudProject(
      project({
        envVars: { API_URL: 'https://x', NODE_OPTIONS: '--max-old-space-size=4096', TOKEN: 'v' },
        secretDeclarations: [
          { name: 'TOKEN', description: 'never sent', required: true, stage: 'both' },
          { name: 'DB_URL', required: false }
        ]
      }),
      repos
    )
    expect(result).toEqual({
      ok: true,
      desired: {
        repos: [{ url: 'https://github.com/Acme/web', fullName: 'acme/web' }],
        envVars: { API_URL: 'https://x' },
        secrets: [
          { name: 'DB_URL', stage: 'runtime' },
          { name: 'TOKEN', stage: 'both' }
        ],
        localOnlyNames: ['NODE_OPTIONS', 'TOKEN']
      }
    })
  })

  it('refuses multi-repo projects until every repo is cloned on boot', () => {
    expect(orcaCloudProjectRepos(project({}, ['repo-a', 'repo-b']), repos)).toEqual({
      ok: false,
      refusal: 'multi_repo'
    })
  })
})

describe('cloudProjectPatch', () => {
  const desired = {
    repos: [{ url: 'https://github.com/acme/web', fullName: 'acme/web' }],
    envVars: { A: '1' },
    secrets: [{ name: 'S', stage: 'runtime' as const }],
    localOnlyNames: []
  }

  it('is null when Cloud already matches, keeping a branch the desktop does not set', () => {
    const remote = {
      repos: [{ url: 'https://github.com/acme/web', fullName: 'acme/web', defaultBranch: 'dev' }],
      envVars: { A: '1' },
      secrets: [{ name: 'S', stage: 'runtime' as const }],
      revision: 3
    }
    expect(cloudProjectPatch(desired, remote)).toBeNull()
  })

  it('replaces variables and declarations wholesale with the revision it read', () => {
    const remote = {
      repos: [{ url: 'https://github.com/acme/web', fullName: 'acme/web', defaultBranch: null }],
      envVars: { A: '1', OLD: 'x' },
      secrets: [{ name: 'S', stage: 'build' as const }],
      revision: 7
    }
    expect(cloudProjectPatch(desired, remote)).toEqual({
      envVars: { A: '1' },
      secrets: [{ name: 'S', stage: 'runtime' }],
      expectedRevision: 7
    })
  })
})

describe('adoptCloudProjectConfig', () => {
  it('takes in what the desktop lacks and lets the desktop win on shared names', () => {
    const adopted = adoptCloudProjectConfig(
      { envVars: { A: 'desktop' }, secretDeclarations: [{ name: 'S', stage: 'runtime' }] },
      {
        envVars: { A: 'cloud', B: 'cloud', S: 'cloud' },
        secrets: [
          { name: 'S', stage: 'build' },
          { name: 'T', stage: 'build' }
        ]
      }
    )
    expect(adopted).toEqual({
      envVars: { A: 'desktop', B: 'cloud' },
      secretDeclarations: [
        { name: 'S', stage: 'runtime' },
        { name: 'T', stage: 'build' }
      ]
    })
  })
})

describe('planCloudProjectSync', () => {
  const cloudRepo = [
    { url: 'https://github.com/acme/web', fullName: 'acme/web', defaultBranch: null }
  ]
  const linked = (config: Project['config'], synced: { envVars: string[]; secrets: string[] }) => ({
    ...project(config),
    cloudTarget: {
      kind: 'orca-cloud' as const,
      projectId: 'env_0123456789',
      machineSize: 'standard' as const,
      secretProviderMode: 'cloud-vault' as const,
      syncedNames: synced
    }
  })

  it('keeps names another desktop added while sending this desktop’s own edit', () => {
    // Both desktops synced A and S; desktop B then added B_VAR and T; this desktop adds C.
    const remote = {
      repos: cloudRepo,
      envVars: { A: '1', B_VAR: 'b' },
      secrets: [
        { name: 'S', stage: 'runtime' as const },
        { name: 'T', stage: 'build' as const }
      ],
      revision: 4
    }
    const plan = planCloudProjectSync(
      linked(
        { envVars: { A: '1', C: 'c' }, secretDeclarations: [{ name: 'S' }] },
        { envVars: ['A'], secrets: ['S'] }
      ),
      repos,
      remote
    )
    expect(plan.ok && plan.patch).toEqual({
      envVars: { A: '1', B_VAR: 'b', C: 'c' },
      expectedRevision: 4
    })
    expect(plan.ok && plan.adopted).toEqual({
      envVars: { A: '1', C: 'c', B_VAR: 'b' },
      secretDeclarations: [{ name: 'S' }, { name: 'T', stage: 'build' }]
    })
    expect(plan.ok && syncedNamesOf(plan.desired)).toEqual({
      envVars: ['A', 'B_VAR', 'C'],
      secrets: ['S', 'T']
    })
  })

  it('removes only the names this desktop synced and has since deleted', () => {
    const remote = {
      repos: cloudRepo,
      envVars: { A: '1', GONE: 'x' },
      secrets: [{ name: 'OLD_SECRET', stage: 'runtime' as const }],
      revision: 2
    }
    const plan = planCloudProjectSync(
      linked({ envVars: { A: '1' } }, { envVars: ['A', 'GONE'], secrets: ['OLD_SECRET'] }),
      repos,
      remote
    )
    expect(plan.ok && plan.adopted).toBeNull()
    expect(plan.ok && plan.patch).toEqual({ envVars: { A: '1' }, secrets: [], expectedRevision: 2 })
  })
})
