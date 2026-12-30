import { describe, expect, it } from 'vitest'
import { pickProjectIconRepo, projectIconRank } from './project-icon-rank'

const detected = { repoIcon: { type: 'image' as const, source: 'favicon' as const, src: 'a' } }
const custom = { repoIcon: { type: 'emoji' as const, emoji: '🚀' } }
const unset = {}

describe('project icon rank', () => {
  it('ranks custom/picked icons above detected images and unset icons', () => {
    expect(projectIconRank(unset)).toBe(0)
    expect(projectIconRank(detected)).toBe(1)
    expect(projectIconRank(custom)).toBe(2)
  })

  it('keeps a remote custom icon over a local detected avatar', () => {
    expect(pickProjectIconRepo(detected, custom, true)).toBe(custom)
  })

  it('keeps the local representative when icon ranks tie', () => {
    const otherCustom = { repoIcon: { type: 'emoji' as const, emoji: '🎯' } }
    expect(pickProjectIconRepo(custom, otherCustom, true)).toBe(otherCustom)
    expect(pickProjectIconRepo(detected, custom, false)).toBe(custom)
    expect(pickProjectIconRepo(custom, detected, true)).toBe(custom)
  })
})
