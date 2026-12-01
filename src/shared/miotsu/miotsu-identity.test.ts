import { describe, expect, it } from 'vitest'
import {
  isMiotsuInstallationId,
  isMiotsuRouteSegment,
  miotsuInstallationUri,
  parseMiotsuInstallationUri,
  parseMiotsuResourceUri,
  validateMiotsuResourceUri
} from './miotsu-identity'

const INSTALLATION = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'

describe('miotsu identity', () => {
  it('accepts every canonical resource URI shape', () => {
    expect(parseMiotsuResourceUri(`saelix-connect://${INSTALLATION}/project/p1`)).toEqual({
      ok: true,
      value: { kind: 'project', installationId: INSTALLATION, id: 'p1' }
    })
    expect(parseMiotsuResourceUri(`saelix-connect://${INSTALLATION}/issue/i1`)).toEqual({
      ok: true,
      value: { kind: 'issue', installationId: INSTALLATION, id: 'i1' }
    })
    expect(parseMiotsuResourceUri(`saelix-connect://${INSTALLATION}/issue/i1/comment/c1`)).toEqual({
      ok: true,
      value: { kind: 'comment', installationId: INSTALLATION, issueId: 'i1', id: 'c1' }
    })
    expect(parseMiotsuResourceUri(`saelix-connect://${INSTALLATION}/issue/i1/link/l1`)).toEqual({
      ok: true,
      value: { kind: 'link', installationId: INSTALLATION, issueId: 'i1', id: 'l1' }
    })
    expect(parseMiotsuResourceUri(`saelix-connect://${INSTALLATION}/attachment/a1`)).toEqual({
      ok: true,
      value: { kind: 'attachment', installationId: INSTALLATION, id: 'a1' }
    })
  })

  it('rejects an uppercase installation UUID', () => {
    const result = parseMiotsuResourceUri(`saelix-connect://${INSTALLATION.toUpperCase()}/issue/i1`)
    expect(result.ok).toBe(false)
  })

  it('rejects a mismatched installation, resource or owning issue id', () => {
    expect(
      validateMiotsuResourceUri(`saelix-connect://${INSTALLATION}/issue/i1`, {
        kind: 'issue',
        installationId: '11111111-1111-1111-1111-111111111111',
        id: 'i1'
      }).ok
    ).toBe(false)
    expect(
      validateMiotsuResourceUri(`saelix-connect://${INSTALLATION}/issue/i1`, {
        kind: 'issue',
        installationId: INSTALLATION,
        id: 'i2'
      }).ok
    ).toBe(false)
    expect(
      validateMiotsuResourceUri(`saelix-connect://${INSTALLATION}/issue/i1/comment/c1`, {
        kind: 'comment',
        installationId: INSTALLATION,
        issueId: 'i2',
        id: 'c1'
      }).ok
    ).toBe(false)
  })

  it('rejects a shape whose kind differs from the identity', () => {
    expect(
      validateMiotsuResourceUri(`saelix-connect://${INSTALLATION}/project/p1`, {
        kind: 'issue',
        installationId: INSTALLATION,
        id: 'p1'
      }).ok
    ).toBe(false)
  })

  it('rejects dot-segment ids', () => {
    expect(parseMiotsuResourceUri(`saelix-connect://${INSTALLATION}/issue/..`).ok).toBe(false)
    expect(parseMiotsuResourceUri(`saelix-connect://${INSTALLATION}/issue/.`).ok).toBe(false)
  })

  it('validates a canonical installation URI', () => {
    expect(parseMiotsuInstallationUri(miotsuInstallationUri(INSTALLATION), INSTALLATION)).toEqual({
      ok: true,
      value: INSTALLATION
    })
    expect(parseMiotsuInstallationUri(miotsuInstallationUri(INSTALLATION), 'x').ok).toBe(false)
    expect(parseMiotsuInstallationUri(`${miotsuInstallationUri(INSTALLATION)}/project/p1`).ok).toBe(
      false
    )
    expect(parseMiotsuInstallationUri(`saelix-connect://${INSTALLATION.toUpperCase()}`).ok).toBe(
      false
    )
  })

  it('accepts only a lowercase UUID as an installation id', () => {
    expect(isMiotsuInstallationId(INSTALLATION)).toBe(true)
    expect(isMiotsuInstallationId(INSTALLATION.toUpperCase())).toBe(false)
  })

  it('rejects route segments that are dot segments or carry separators', () => {
    expect(isMiotsuRouteSegment('acme.MKT')).toBe(true)
    expect(isMiotsuRouteSegment('..')).toBe(false)
    expect(isMiotsuRouteSegment('.')).toBe(false)
    expect(isMiotsuRouteSegment('a/b')).toBe(false)
  })
})
