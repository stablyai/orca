import { describe, expect, it } from 'vitest'
import {
  MAX_PROJECT_TAG_LENGTH,
  MAX_PROJECT_TAGS,
  normalizeProjectTag,
  normalizeProjectTags,
  projectsWithCliTags
} from './project-tags'
import type { Project } from './project-types'

function project(id: string, tags?: string[]): Project {
  return {
    id,
    displayName: id,
    badgeColor: '#000',
    sourceRepoIds: [],
    createdAt: 1,
    updatedAt: 1,
    ...(tags ? { tags } : {})
  }
}

describe('normalizeProjectTags', () => {
  it('trims, lowercases, hyphenates whitespace, drops empties, and dedupes', () => {
    expect(
      normalizeProjectTags(['  Research ', 'RESEARCH', '', '  ', 'student supervision', '-'])
    ).toEqual(['research', 'student-supervision'])
    expect(normalizeProjectTag('Student Supervision')).toBe('student-supervision')
  })

  it('caps tag length and count, keeping first unique values', () => {
    expect(normalizeProjectTags(['a'.repeat(80)])).toEqual(['a'.repeat(MAX_PROJECT_TAG_LENGTH)])
    const overflow = Array.from({ length: MAX_PROJECT_TAGS + 5 }, (_, index) => `tag-${index}`)
    expect(normalizeProjectTags(overflow)).toEqual(overflow.slice(0, MAX_PROJECT_TAGS))
  })
})

describe('projectsWithCliTags', () => {
  it('always emits a tags array and filters by a normalized tag', () => {
    const listed = projectsWithCliTags(
      [project('untagged'), project('thesis', [' Research ', 'student-supervision'])],
      'research'
    )
    expect(listed).toEqual([
      expect.objectContaining({
        id: 'thesis',
        tags: ['research', 'student-supervision']
      })
    ])
    expect(projectsWithCliTags([project('untagged')])[0]?.tags).toEqual([])
  })
})
