import { describe, expect, it } from 'vitest'
import {
  resolveCloudBotProjectPolicy,
  unifyLegacyCloudProject
} from './project-cloud-target-adapter'

describe('Cloud Project alignment adapter', () => {
  it('collapses legacy Cloud environment + CloudApiProject into one unified Project', () => {
    const project = unifyLegacyCloudProject({
      environment: {
        id: 'env_1',
        name: 'Acme Cloud Env',
        repos: [
          { url: 'https://github.com/acme/api', defaultBranch: 'main' },
          { url: 'https://github.com/acme/sdk', defaultBranch: 'main' }
        ],
        installScript: 'pnpm install --frozen-lockfile',
        envVarNames: ['NPM_TOKEN', 'DATABASE_URL'],
        machineSize: 'large',
        activeBuildId: 'build_42',
        githubInstallationId: 'inst_9'
      },
      apiProject: {
        id: 'proj_acme',
        name: 'Acme Platform',
        repoUrl: 'https://github.com/acme/api',
        defaultRef: 'main',
        region: 'iad1'
      },
      now: 12345
    })

    expect(project.id).toBe('proj_acme')
    expect(project.displayName).toBe('Acme Platform')
    expect(project.isStandalone).toBe(true)
    expect(project.members?.map((m) => m.displayName)).toEqual(['api', 'sdk'])
    expect(project.config?.secretDeclarations?.map((d) => d.name)).toEqual([
      'NPM_TOKEN',
      'DATABASE_URL'
    ])
    expect(project.cloudTarget).toEqual({
      machineSize: 'large',
      region: 'iad1',
      activeBuildId: 'build_42',
      githubInstallationId: 'inst_9',
      secretProviderMode: 'hybrid',
      installScriptOverride: 'pnpm install --frozen-lockfile'
    })

    // Cloud Bot policy excludes ambient secrets and includes all Project git repos.
    const policy = resolveCloudBotProjectPolicy({
      project,
      botSecretGrants: ['NPM_TOKEN', 'AMBIENT_PERSONAL_KEY']
    })
    expect(policy.primaryRepos.map((r) => r.displayName)).toEqual(['api', 'sdk'])
    expect(policy.allowedSecretNames).toEqual(['NPM_TOKEN'])
    expect(policy.activeBuildId).toBe('build_42')
  })
})
