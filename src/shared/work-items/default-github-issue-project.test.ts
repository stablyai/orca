import { describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../execution-host/execution-host'
import { validateDesktopSettingsUpdate } from '../desktop-settings/desktop-settings-update-schema'
import { getDefaultSettings } from '../orca-profiles/constants'
import { CLIENT_READABLE_SETTINGS } from '../rpc-contract/client-ui/client-readable-setting-declarations'
import { SettingsUpdate } from '../rpc-contract/client-ui/client-settings-params'
import type { ProjectHostSetup } from '../project/project-types'
import type { Repo } from '../repository/repo-types'
import {
  normalizeDefaultGitHubIssueRepoId,
  resolveGitHubWorkItemStartRepo
} from './default-github-issue-project'

const REMOTE_HOST = toRuntimeExecutionHostId('devbox')
const SSH_HOST = toSshExecutionHostId('builder')

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#666666',
    addedAt: 1,
    ...overrides
  }
}

function makeSetup(
  overrides: Partial<ProjectHostSetup> &
    Pick<ProjectHostSetup, 'id' | 'projectId' | 'hostId' | 'repoId' | 'path'>
): ProjectHostSetup {
  return {
    displayName: overrides.repoId,
    setupState: 'ready',
    setupMethod: 'imported-existing-folder',
    createdAt: 1,
    updatedAt: 1,
    ...overrides
  }
}

describe('normalizeDefaultGitHubIssueRepoId', () => {
  it('returns trimmed non-empty ids and null for empty or invalid values', () => {
    expect(normalizeDefaultGitHubIssueRepoId('home-repo')).toBe('home-repo')
    expect(normalizeDefaultGitHubIssueRepoId('  home-repo  ')).toBe('home-repo')
    expect(normalizeDefaultGitHubIssueRepoId(null)).toBeNull()
    expect(normalizeDefaultGitHubIssueRepoId(undefined)).toBeNull()
    expect(normalizeDefaultGitHubIssueRepoId('')).toBeNull()
    expect(normalizeDefaultGitHubIssueRepoId('   ')).toBeNull()
    expect(normalizeDefaultGitHubIssueRepoId(123)).toBeNull()
    expect(normalizeDefaultGitHubIssueRepoId('bad\0id')).toBeNull()
    expect(normalizeDefaultGitHubIssueRepoId('a'.repeat(513))).toBeNull()
  })
})

describe('resolveGitHubWorkItemStartRepo', () => {
  const homeRepo = makeRepo({
    id: 'repo-home',
    path: '/Users/dev/home-repo',
    displayName: 'Home Repo',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  const folderHomeRepo = makeRepo({
    id: 'repo-home-folder',
    path: '/Users/dev/home-folder',
    displayName: 'Home Folder',
    kind: 'folder',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  const apiRepo = makeRepo({
    id: 'repo-api',
    path: '/Users/dev/api',
    displayName: 'API',
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  const hiddenHomeRepo = makeRepo({
    id: 'repo-hidden',
    path: '/Users/dev/hidden',
    displayName: 'Hidden Home',
    hiddenAt: 1_700_000_000_000,
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  const repos = [homeRepo, folderHomeRepo, apiRepo, hiddenHomeRepo]

  it('uses the issue own repository when defaultGitHubIssueRepoId is unset or null', () => {
    const result = resolveGitHubWorkItemStartRepo({
      item: {
        type: 'issue',
        number: 103598,
        repoId: apiRepo.id,
        url: 'https://github.com/acme/api/issues/103598'
      },
      defaultGitHubIssueRepoId: null,
      repos
    })

    expect(result).toEqual({
      initialRepoId: apiRepo.id,
      defaultRepo: null
    })
  })

  it('preselects the configured default project for GitHub issues, including folder projects', () => {
    const gitResult = resolveGitHubWorkItemStartRepo({
      item: {
        type: 'issue',
        number: 103598,
        repoId: apiRepo.id,
        url: 'https://github.com/acme/api/issues/103598'
      },
      defaultGitHubIssueRepoId: homeRepo.id,
      repos
    })
    expect(gitResult).toEqual({
      initialRepoId: homeRepo.id,
      defaultRepo: homeRepo
    })

    const folderResult = resolveGitHubWorkItemStartRepo({
      item: {
        type: 'issue',
        number: 103598,
        repoId: apiRepo.id,
        url: 'https://github.com/acme/api/issues/103598'
      },
      defaultGitHubIssueRepoId: folderHomeRepo.id,
      repos
    })
    expect(folderResult).toEqual({
      initialRepoId: folderHomeRepo.id,
      defaultRepo: folderHomeRepo
    })
  })

  it('falls back cleanly to the issue own repository when the saved default project is missing, hidden, unactionable, or not ready', () => {
    const issue = {
      type: 'issue' as const,
      number: 12,
      repoId: apiRepo.id,
      url: 'https://github.com/acme/api/issues/12'
    }

    expect(
      resolveGitHubWorkItemStartRepo({
        item: issue,
        defaultGitHubIssueRepoId: 'repo-deleted',
        repos
      })
    ).toEqual({ initialRepoId: apiRepo.id, defaultRepo: null })

    expect(
      resolveGitHubWorkItemStartRepo({
        item: issue,
        defaultGitHubIssueRepoId: hiddenHomeRepo.id,
        repos
      })
    ).toEqual({ initialRepoId: apiRepo.id, defaultRepo: null })

    const remoteHomeRepo = makeRepo({
      id: 'repo-remote-home',
      path: '/srv/home',
      executionHostId: REMOTE_HOST
    })
    expect(
      resolveGitHubWorkItemStartRepo({
        item: issue,
        defaultGitHubIssueRepoId: remoteHomeRepo.id,
        repos: [...repos, remoteHomeRepo],
        actionableHostIds: new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
      })
    ).toEqual({ initialRepoId: apiRepo.id, defaultRepo: null })

    expect(
      resolveGitHubWorkItemStartRepo({
        item: issue,
        defaultGitHubIssueRepoId: homeRepo.id,
        repos,
        projectHostSetups: [
          makeSetup({
            id: 'setup-home',
            projectId: 'github:acme/home',
            hostId: LOCAL_EXECUTION_HOST_ID,
            repoId: homeRepo.id,
            path: homeRepo.path,
            setupState: 'not-set-up'
          })
        ]
      })
    ).toEqual({ initialRepoId: apiRepo.id, defaultRepo: null })
  })

  it('always keeps GitHub pull requests on their own repository even when a default project is configured', () => {
    const prResult = resolveGitHubWorkItemStartRepo({
      item: {
        type: 'pr',
        number: 77,
        repoId: apiRepo.id,
        url: 'https://github.com/acme/api/pull/77'
      },
      defaultGitHubIssueRepoId: homeRepo.id,
      repos
    })
    expect(prResult).toEqual({
      initialRepoId: apiRepo.id,
      defaultRepo: null
    })

    const mistaggedPrUrlResult = resolveGitHubWorkItemStartRepo({
      item: {
        type: 'issue',
        number: 77,
        repoId: apiRepo.id,
        url: 'https://github.com/acme/api/pull/77'
      },
      defaultGitHubIssueRepoId: homeRepo.id,
      repos
    })
    expect(mistaggedPrUrlResult).toEqual({
      initialRepoId: apiRepo.id,
      defaultRepo: null
    })
  })

  it('prefers preferredHostId, then issueHostId, then local host for same-id host twins', () => {
    const localTwin = makeRepo({
      id: 'twin-home',
      path: '/Users/dev/home',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const remoteTwin = makeRepo({
      id: 'twin-home',
      path: '/srv/home',
      executionHostId: REMOTE_HOST
    })
    const sshTwin = makeRepo({
      id: 'twin-home',
      path: '/opt/home',
      executionHostId: SSH_HOST
    })
    const twinRepos = [sshTwin, remoteTwin, localTwin]

    const sshIssue = {
      type: 'issue' as const,
      number: 10,
      repoId: apiRepo.id,
      repoHostId: SSH_HOST,
      url: 'https://github.com/acme/api/issues/10'
    }

    expect(
      resolveGitHubWorkItemStartRepo({
        item: sshIssue,
        defaultGitHubIssueRepoId: 'twin-home',
        repos: twinRepos,
        preferredHostId: REMOTE_HOST
      }).defaultRepo
    ).toBe(remoteTwin)

    expect(
      resolveGitHubWorkItemStartRepo({
        item: sshIssue,
        defaultGitHubIssueRepoId: 'twin-home',
        repos: twinRepos
      }).defaultRepo
    ).toBe(sshTwin)

    expect(
      resolveGitHubWorkItemStartRepo({
        item: {
          type: 'issue',
          number: 10,
          repoId: apiRepo.id,
          url: 'https://github.com/acme/api/issues/10'
        },
        defaultGitHubIssueRepoId: 'twin-home',
        repos: twinRepos
      }).defaultRepo
    ).toBe(localTwin)
  })
})

describe('defaultGitHubIssueRepoId settings and RPC validation', () => {
  it('defaults to null and round-trips through desktop validation, RPC params, and client-readable projection', () => {
    expect(getDefaultSettings('/home/u').defaultGitHubIssueRepoId).toBeNull()

    expect(validateDesktopSettingsUpdate({ defaultGitHubIssueRepoId: 'repo-home' })).toEqual({
      defaultGitHubIssueRepoId: 'repo-home'
    })
    expect(validateDesktopSettingsUpdate({ defaultGitHubIssueRepoId: null })).toEqual({
      defaultGitHubIssueRepoId: null
    })
    expect(() => validateDesktopSettingsUpdate({ defaultGitHubIssueRepoId: '' })).toThrow(
      /defaultGitHubIssueRepoId/
    )
    expect(() => validateDesktopSettingsUpdate({ defaultGitHubIssueRepoId: '   ' })).toThrow(
      /defaultGitHubIssueRepoId/
    )
    expect(() => validateDesktopSettingsUpdate({ defaultGitHubIssueRepoId: 42 })).toThrow(
      /defaultGitHubIssueRepoId/
    )

    expect(SettingsUpdate.parse({ defaultGitHubIssueRepoId: '  repo-home  ' })).toEqual({
      defaultGitHubIssueRepoId: 'repo-home'
    })
    expect(SettingsUpdate.parse({ defaultGitHubIssueRepoId: null })).toEqual({
      defaultGitHubIssueRepoId: null
    })
    expect(SettingsUpdate.safeParse({ defaultGitHubIssueRepoId: '' }).success).toBe(false)
    expect(SettingsUpdate.safeParse({ defaultGitHubIssueRepoId: 'bad\0id' }).success).toBe(false)

    expect(CLIENT_READABLE_SETTINGS.defaultGitHubIssueRepoId.read(' repo-home ')).toBe('repo-home')
    expect(CLIENT_READABLE_SETTINGS.defaultGitHubIssueRepoId.read(undefined)).toBeNull()
    expect(CLIENT_READABLE_SETTINGS.defaultGitHubIssueRepoId.read('')).toBeNull()
  })
})
