import { describe, expect, it } from 'vitest'
import { generatedBranchPath, sanitizeBranchSlug } from './branch-name-from-work'

describe('sanitizeBranchSlug', () => {
  it('bounds the leaf to the word cap when no configured prefix is provided', () => {
    expect(sanitizeBranchSlug('Fix OAuth token refresh flow')).toBe('fix-oauth-token-refresh')
    expect(sanitizeBranchSlug('---!!!---')).toBe('')
  })

  it('strips an echoed configured prefix before applying the leaf word cap', () => {
    expect(sanitizeBranchSlug('feat/fix-oauth-token-refresh', 'feat')).toBe(
      'fix-oauth-token-refresh'
    )
    expect(sanitizeBranchSlug('alice/feat/fix-oauth-token-refresh', 'alice/feat')).toBe(
      'fix-oauth-token-refresh'
    )
    expect(
      sanitizeBranchSlug('org/team/alice/feat/fix-oauth-token-refresh-flow', 'org/team/alice/feat')
    ).toBe('fix-oauth-token-refresh')
  })

  it('strips a configured prefix the model echoed in dash form', () => {
    expect(sanitizeBranchSlug('alice-feat-fix-login', 'alice/feat')).toBe('fix-login')
  })

  it('returns empty when the model output contains only the configured prefix', () => {
    expect(sanitizeBranchSlug('alice/feat', 'alice/feat')).toBe('')
    expect(sanitizeBranchSlug('org/team/alice/feat/', 'org/team/alice/feat')).toBe('')
  })

  it('does not strip a prefix that only partially matches the first word', () => {
    expect(sanitizeBranchSlug('feature-login-page-fix', 'feat')).toBe('feature-login-page-fix')
  })

  it('folds accented Latin letters instead of splitting words on them', () => {
    expect(
      ['corrigir-tradução', 'Größe ändern', 'łódź-map'].map((raw) => sanitizeBranchSlug(raw))
    ).toEqual(['corrigir-traducao', 'grosse-andern', 'lodz-map'])
  })

  it('strips an accented configured prefix the model echoed without accents', () => {
    expect(sanitizeBranchSlug('jose/añadir-búsqueda', 'josé')).toBe('anadir-busqueda')
  })
})

describe('generatedBranchPath', () => {
  const path = (raw: string, prefix?: string) =>
    generatedBranchPath(raw, sanitizeBranchSlug(raw, prefix), prefix)

  it('keeps an explicit type within the word cap after stripping an echoed prefix', () => {
    expect(path('team-fix/123-login-page-crash', 'team')).toBe('fix/123-login-page')
    expect(path('team/fix/123-login', 'team')).toBe('fix/123-login')
    expect(path('fix/123-login', 'fix')).toBeUndefined()
  })

  it('keeps completed names distinct from starter leaves after restart', () => {
    expect(path('fix/octopus')).toBeUndefined()
    expect(path('fix/octopus-2')).toBeUndefined()
  })

  it.each(['CON/login', 'fix/LPT9', 'team-con/login', 'fix/a/b', 'fix//login', 'fix/a b'])(
    'falls back to a flat slug for %s',
    (raw) => {
      expect(path(raw, 'team')).toBeUndefined()
    }
  )
})
