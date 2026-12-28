import { sliceAtCodeUnitLimit } from '../text/surrogate-safe-text-slice'
import type { Project } from './project-types'

export const MAX_PROJECT_TAG_LENGTH = 48
export const MAX_PROJECT_TAGS = 32

// oxlint-disable-next-line no-control-regex -- detect ASCII/C1 controls in user-authored tags
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/
const WHITESPACE_OR_HYPHEN_RUN = /[\s-]+/g

export function normalizeProjectTag(raw: string): string | null {
  // Why: dropping a control character would merge its neighbours (`student\tsupervision` -> `studentsupervision`), so reject the whole tag.
  if (CONTROL_CHARS.test(raw)) {
    return null
  }
  const collapsed = raw
    .trim()
    .toLowerCase()
    .replace(WHITESPACE_OR_HYPHEN_RUN, '-')
    .replace(/^-+|-+$/g, '')
  if (!collapsed) {
    return null
  }
  const sliced = sliceAtCodeUnitLimit(collapsed, MAX_PROJECT_TAG_LENGTH).replace(/-+$/g, '')
  return sliced || null
}

export function normalizeProjectTags(raw: readonly string[] | undefined): string[] {
  if (!raw || raw.length === 0) {
    return []
  }
  const seen = new Set<string>()
  const tags: string[] = []
  for (const entry of raw) {
    if (tags.length >= MAX_PROJECT_TAGS) {
      break
    }
    const tag = normalizeProjectTag(entry)
    if (tag === null || seen.has(tag)) {
      continue
    }
    seen.add(tag)
    tags.push(tag)
  }
  return tags
}

export function projectTags(project: Pick<Project, 'tags'>): string[] {
  return normalizeProjectTags(project.tags)
}

export function collectProjectTagCatalog(projects: readonly Pick<Project, 'tags'>[]): string[] {
  const seen = new Set<string>()
  const tags: string[] = []
  for (const project of projects) {
    for (const tag of projectTags(project)) {
      if (seen.has(tag)) {
        continue
      }
      seen.add(tag)
      tags.push(tag)
    }
  }
  return tags.sort()
}

/** Always attach `tags` (possibly `[]`) so CLI JSON never omits the field. */
export function projectsWithCliTags(projects: readonly Project[], tagFilter?: string): Project[] {
  const listed = projects.map((project) => ({ ...project, tags: projectTags(project) }))
  if (tagFilter === undefined) {
    return listed
  }
  return listed.filter((project) => (project.tags ?? []).includes(tagFilter))
}
