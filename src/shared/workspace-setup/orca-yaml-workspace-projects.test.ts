import { describe, expect, it } from 'vitest'
import { parseOrcaYaml } from './orca-yaml'
import { findWorkspaceProject } from './orca-yaml-workspace-projects'

describe('orca.yaml projects', () => {
  it('keeps workspace-relative paths only and matches a project by name or alias', () => {
    const projects =
      parseOrcaYaml(`
projects:
  - name: Atlas
    aliases: [AT, atlas, ' ']
    paths:
      - repos/atlas-web/
      - ./notes/atlas
      - ../outside
      - /etc
      - C:/Users
      - repos/.git/hooks
      - notes\\atlas\\specs
  - name: atlas
    paths: [dup]
  - paths: [nameless]
`)?.projects ?? []
    expect(projects).toEqual([
      {
        name: 'Atlas',
        aliases: ['AT'],
        paths: ['repos/atlas-web', 'notes/atlas', 'notes/atlas/specs']
      }
    ])
    expect(findWorkspaceProject(projects, 'at')?.name).toBe('Atlas')
    expect(findWorkspaceProject(projects, 'Orbit')).toBeUndefined()
  })
})
