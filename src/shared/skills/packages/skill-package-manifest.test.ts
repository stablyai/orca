import { describe, expect, it } from 'vitest'
import { computeSkillPackageDigest, parseSkillPackageManifest } from './skill-package-manifest'

function manifest(paths: string[]): unknown {
  const files = paths.map((path) => ({
    path,
    size: 1,
    executable: false,
    classification: 'text' as const,
    sha256: 'a'.repeat(64),
    identitySha256: 'a'.repeat(64)
  }))
  return {
    schemaVersion: 1,
    packageId: 'package_1',
    versionId: 'version_1',
    name: 'demo',
    description: '',
    createdAt: '2026-11-08T00:00:00.000Z',
    files,
    packageDigest: computeSkillPackageDigest(files)
  }
}

describe('skill package manifest paths', () => {
  it('rejects a file where another path needs a folder, before extraction hits the filesystem', () => {
    for (const paths of [
      ['SKILL.md', 'docs', 'docs/guide.md'],
      ['Docs', 'SKILL.md', 'docs/guide.md'],
      ['Docs/guide.md', 'SKILL.md', 'docs'],
      ['SKILL.md', 'a/B', 'a/b/c.md']
    ]) {
      expect(() => parseSkillPackageManifest(manifest(paths))).toThrow(
        'skill-package-path-collision'
      )
    }
  })

  it('accepts a sibling that only shares a name prefix with a folder', () => {
    expect(() =>
      parseSkillPackageManifest(manifest(['SKILL.md', 'docs-extra.md', 'docs/guide.md']))
    ).not.toThrow()
  })
})
