import type { ProjectGroup } from '../project/groups/project-group-types'
import {
  buildProjectGroupChildIndex,
  type ProjectGroupChildIndex
} from '../project/groups/project-groups'

export type FolderHostGroup = Pick<
  ProjectGroup,
  'id' | 'parentGroupId' | 'connectionId' | 'executionHostId'
>
export type FolderHostGroupIndex = {
  groups: readonly FolderHostGroup[]
  byId: ReadonlyMap<string, readonly FolderHostGroup[]>
  children: ProjectGroupChildIndex
}

export type CatalogGroups = readonly (Omit<FolderHostGroup, 'parentGroupId'> & {
  parentGroupId?: string | null
})[]

export function normalizeFolderHostGroups(catalog: CatalogGroups): FolderHostGroup[] {
  return catalog.map((group) => ({ ...group, parentGroupId: group.parentGroupId ?? null }))
}

export function buildFolderHostGroupIndex(catalog: CatalogGroups): FolderHostGroupIndex {
  const groups = normalizeFolderHostGroups(catalog)
  const byId = new Map<string, FolderHostGroup[]>()
  for (const group of groups) {
    const bucket = byId.get(group.id) ?? []
    bucket.push(group)
    byId.set(group.id, bucket)
  }
  return { groups, byId, children: buildProjectGroupChildIndex(groups) }
}
