import { describe, expect, it } from 'vitest'
import type { Project } from '../project-types'
import {
  isMultiRepoProject,
  orcaCloudProjectCheckouts,
  orcaCloudSandboxProjectId
} from './project-cloud-checkouts'

const repo = (id: string, fullName: string) => ({
  id,
  gitRemoteIdentity: {
    canonicalKey: `github.com/${fullName}`,
    remoteName: 'origin',
    remoteUrl: `git@github.com:${fullName}.git`
  }
})
const repos = [repo('r-api', 'acme/api'), repo('r-web', 'acme/web'), repo('r-web2', 'acme/web')]

function project(members: Project['members']): Pick<Project, 'members'> {
  return { members }
}

describe('orcaCloudProjectCheckouts', () => {
  it('gives each GitHub repository its own plain folder, in member order, with its base branch', () => {
    const checkouts = orcaCloudProjectCheckouts(
      project([
        { id: 'root', displayName: 'shop', kind: 'folder' },
        {
          id: 'a',
          displayName: 'API service',
          kind: 'git',
          repoId: 'r-api',
          defaultBaseBranch: 'origin/develop'
        },
        { id: 'w', displayName: 'web', kind: 'git', repoId: 'r-web', relativePath: 'apps/web' },
        // The same repository twice clones once.
        { id: 'w2', displayName: 'web copy', kind: 'git', repoId: 'r-web2' }
      ]),
      repos
    )
    expect(checkouts).toEqual([
      {
        url: 'https://github.com/acme/api',
        fullName: 'acme/api',
        dir: 'API-service',
        memberId: 'a',
        ref: 'develop'
      },
      { url: 'https://github.com/acme/web', fullName: 'acme/web', dir: 'apps-web', memberId: 'w' }
    ])
  })

  it('keeps folder names unique without regard to case, and never hidden', () => {
    const checkouts = orcaCloudProjectCheckouts(
      project([
        { id: 'a', displayName: 'App', kind: 'git', repoId: 'r-api' },
        { id: 'b', displayName: '.app', kind: 'git', repoId: 'r-web' }
      ]),
      repos
    )
    expect(checkouts?.map((checkout) => checkout.dir)).toEqual(['App', 'app-2'])
  })

  it('is null for one repository, a member not on GitHub, or a single git member', () => {
    expect(
      orcaCloudProjectCheckouts(
        project([{ id: 'a', displayName: 'a', kind: 'git', repoId: 'r-api' }]),
        repos
      )
    ).toBeNull()
    expect(
      orcaCloudProjectCheckouts(
        project([
          { id: 'a', displayName: 'a', kind: 'git', repoId: 'r-api' },
          { id: 'x', displayName: 'x', kind: 'git', repoId: 'nowhere' }
        ]),
        repos
      )
    ).toBeNull()
    expect(isMultiRepoProject(project([{ id: 'f', displayName: 'f', kind: 'folder' }]))).toBe(false)
  })

  it('names the sandbox’s project apart from this computer’s', () => {
    expect(orcaCloudSandboxProjectId('p1')).toBe('orca-cloud:p1')
  })
})
