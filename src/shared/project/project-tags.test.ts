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

  it('rejects tags containing control characters instead of stripping them', () => {
    expect(normalizeProjectTag('student\tsupervision')).toBeNull()
    expect(normalizeProjectTag('research\n')).toBeNull()
    expect(normalizeProjectTag('a\u0000b')).toBeNull()
    expect(normalizeProjectTag('a\u0085b')).toBeNull()
    expect(normalizeProjectTags(['student\tsupervision', 'research', 'ok\u007f'])).toEqual([
      'research'
    ])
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

  it('does not match a control-containing stored tag against its joined spelling', () => {
    const listed = projectsWithCliTags([project('thesis', ['student\tsupervision'])])
    expect(listed[0]?.tags).toEqual([])
    expect(
      projectsWithCliTags([project('thesis', ['student\tsupervision'])], 'studentsupervision')
    ).toEqual([])
  })
})
