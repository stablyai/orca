import { expect, it } from 'vitest'
import {
  adoptEndpointProject,
  translateProjectMembersForEndpoint
} from './endpoint-catalog-adoption'

it('keeps a nested import path on its originating runtime across a catalog round trip', () => {
  const target = { kind: 'environment', environmentId: 'dev' } as const
  const member = {
    id: 'm',
    displayName: 'app',
    kind: 'git' as const,
    repoId: 'app',
    sourcePath: 'D:/work/app'
  }
  const project = adoptEndpointProject(target, {
    id: 'p',
    displayName: 'work',
    badgeColor: '#000000',
    sourceRepoIds: ['app'],
    createdAt: 1,
    updatedAt: 1,
    members: [member]
  })
  expect(project.members).toEqual([{ ...member, sourceHostId: 'runtime:dev' }])
  expect(translateProjectMembersForEndpoint(target, project.members)).toEqual([
    { ...member, sourceHostId: 'local' }
  ])
})
