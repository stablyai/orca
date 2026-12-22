import { describe, expect, it } from 'vitest'
import { normalizeSkillBundleName } from './skill-bundle-name'

describe('normalizeSkillBundleName', () => {
  it('spells out Latin letters that NFKD cannot decompose', () => {
    expect(
      ['Søren Review', 'Łukasz Lint', 'Straße Guide ①'].map((name) =>
        normalizeSkillBundleName(name)
      )
    ).toEqual(['soren-review', 'lukasz-lint', 'strasse-guide-1'])
  })
})
