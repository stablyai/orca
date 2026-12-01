import { describe, expect, it } from 'vitest'
import type { SaelixConnectCapability } from '../saelix-connect/discovery-manifest'
import { evaluateMiotsuCapabilities, selectMiotsuV1Scopes } from './miotsu-capabilities'

const CAPABILITY = (name: string, version = 1): SaelixConnectCapability => ({
  name,
  version,
  tier: 'optional'
})

describe('miotsu capabilities', () => {
  it('refuses a scope outside the v1 set instead of requesting it', () => {
    expect(selectMiotsuV1Scopes(['issue:read', 'issue:update', 'audit:read'])).toEqual({
      accepted: ['issue:read', 'audit:read'],
      refused: ['issue:update']
    })
  })

  it('offers the whole v1 set when the manifest names no scopes', () => {
    const selection = selectMiotsuV1Scopes()
    expect(selection.refused).toEqual([])
    expect(selection.accepted).toContain('pull-request:link')
  })

  it('enables known capabilities and refuses deferred, unknown and newer versions', () => {
    const decision = evaluateMiotsuCapabilities([
      CAPABILITY('projects.read'),
      CAPABILITY('issues.update'),
      CAPABILITY('future.thing'),
      CAPABILITY('issues.read', 2),
      CAPABILITY('mcp.tools')
    ])
    expect(decision.enabled).toEqual([{ name: 'projects.read', version: 1 }])
    expect(decision.refused).toEqual([
      { name: 'issues.update', version: 1, reason: 'deferred' },
      { name: 'future.thing', version: 1, reason: 'not_implemented' },
      { name: 'issues.read', version: 2, reason: 'version_not_implemented' },
      { name: 'mcp.tools', version: 1, reason: 'not_implemented' }
    ])
  })

  it('cannot be made to enable a deferred capability by an implemented override', () => {
    const decision = evaluateMiotsuCapabilities([CAPABILITY('issues.archive')], {
      'issues.archive': 1
    })
    expect(decision.enabled).toEqual([])
    expect(decision.refused[0]?.reason).toBe('deferred')
  })
})
