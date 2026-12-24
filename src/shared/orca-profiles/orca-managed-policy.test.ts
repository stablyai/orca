import { describe, expect, it } from 'vitest'
import { evaluateManagedAuthGate } from './orca-managed-auth-gate'
import {
  DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
  managedPolicyDisablesRemoteAccess,
  parseRawManagedPolicy,
  type OrcaManagedPolicyLoadState
} from './orca-managed-policy'

describe('parseRawManagedPolicy', () => {
  it('parses camelCase and PascalCase keys, REG_DWORD booleans, and string org lists', () => {
    expect(
      parseRawManagedPolicy(
        {
          RequireSignIn: 1,
          AllowedOrgIds: 'org_acme, org_beta',
          SsoDomainHint: 'ACME.COM',
          OfflineGraceHours: 24
        },
        'windows-registry'
      )
    ).toEqual({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme', 'org_beta'],
        ssoDomainHint: 'acme.com',
        offlineGraceHours: 24,
        source: 'windows-registry'
      }
    })
  })

  it('implies requireSignIn when allowedOrgIds is non-empty and defaults offlineGraceHours', () => {
    expect(parseRawManagedPolicy({ allowedOrgIds: ['org_acme'] }, 'macos-mdm')).toEqual({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        offlineGraceHours: DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
        source: 'macos-mdm'
      }
    })
  })

  it('returns none when requireSignIn is false and no allowedOrgIds are set', () => {
    expect(parseRawManagedPolicy({ requireSignIn: false }, 'linux-etc')).toEqual({ status: 'none' })
  })

  it('supports telemetry-only managed policy without forcing sign-in', () => {
    const parsed = parseRawManagedPolicy({ disableTelemetry: true }, 'linux-etc')
    expect(parsed).toEqual({
      status: 'active',
      policy: {
        requireSignIn: false,
        offlineGraceHours: DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
        disableTelemetry: true,
        source: 'linux-etc'
      }
    })
    // Telemetry-only policies must not raise an auth gate (no sign-in copy, no gating).
    expect(evaluateManagedAuthGate(parsed, { state: 'local' })).toBeUndefined()
  })

  it('disables remote access on its own, without forcing sign-in', () => {
    const parsed = parseRawManagedPolicy({ disableRemoteAccess: true }, 'linux-etc')
    expect(parsed).toEqual({
      status: 'active',
      policy: {
        requireSignIn: false,
        offlineGraceHours: DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
        disableRemoteAccess: true,
        source: 'linux-etc'
      }
    })
    expect(managedPolicyDisablesRemoteAccess(parsed)).toBe(true)
    expect(evaluateManagedAuthGate(parsed, { state: 'local' })).toBeUndefined()
  })

  it('reads disableRemoteAccess in any casing and as a REG_DWORD', () => {
    for (const raw of [
      { DisableRemoteAccess: 1 },
      { disableremoteaccess: true },
      { DISABLEREMOTEACCESS: 'true' }
    ]) {
      expect(managedPolicyDisablesRemoteAccess(parseRawManagedPolicy(raw, 'macos-mdm'))).toBe(true)
    }
  })

  it('leaves remote access alone when disableRemoteAccess is off or absent', () => {
    for (const value of [false, 0, null, undefined]) {
      expect(parseRawManagedPolicy({ disableRemoteAccess: value }, 'linux-etc')).toEqual({
        status: 'none'
      })
    }
    const telemetryOnly = parseRawManagedPolicy({ disableTelemetry: true }, 'linux-etc')
    expect(managedPolicyDisablesRemoteAccess(telemetryOnly)).toBe(false)
  })

  it('combines disableRemoteAccess with the other settings', () => {
    expect(
      parseRawManagedPolicy(
        { requireSignIn: true, disableTelemetry: true, disableRemoteAccess: true },
        'macos-mdm'
      )
    ).toMatchObject({
      status: 'active',
      policy: { requireSignIn: true, disableTelemetry: true, disableRemoteAccess: true }
    })
  })

  it('fails closed on an unreadable disableRemoteAccess', () => {
    const parsed = parseRawManagedPolicy({ disableRemoteAccess: 'maybe' }, 'linux-etc')
    expect(parsed).toMatchObject({
      status: 'invalid',
      errorCode: 'invalid-disable-remote-access'
    })
    expect(managedPolicyDisablesRemoteAccess(parsed)).toBe(true)
  })

  it('fails closed on contradictory or malformed policies', () => {
    expect(
      parseRawManagedPolicy({ requireSignIn: false, allowedOrgIds: ['org_acme'] }, 'macos-mdm')
        .status
    ).toBe('invalid')
    expect(parseRawManagedPolicy({ allowedOrgIds: ['bad org id!'] }, 'macos-mdm').status).toBe(
      'invalid'
    )
    expect(
      parseRawManagedPolicy({ requireSignIn: true, offlineGraceHours: 0 }, 'macos-mdm').status
    ).toBe('invalid')
    expect(parseRawManagedPolicy('not-an-object', 'linux-etc').status).toBe('invalid')
  })

  it('codes policy-value errors and keeps their English for RPC refusals', () => {
    const state = parseRawManagedPolicy({ requireSignIn: true, offlineGraceHours: 0 }, 'macos-mdm')
    expect(state).toEqual({
      status: 'invalid',
      source: 'macos-mdm',
      error: 'offlineGraceHours must be an integer between 1 and 720.',
      errorCode: 'invalid-offline-grace-hours'
    })
    expect(evaluateManagedAuthGate(state, { state: 'connected' })).toMatchObject({
      error: 'offlineGraceHours must be an integer between 1 and 720.',
      errorCode: 'invalid-offline-grace-hours'
    })
  })

  it('ignores unknown keys including removed update keys without error', () => {
    expect(
      parseRawManagedPolicy(
        {
          disableUpdates: true,
          updateChannel: 'stable',
          minimumVersion: '1.4.260',
          updateDelayDays: 14,
          unknownFutureKey: null
        },
        'linux-etc'
      )
    ).toEqual({ status: 'none' })

    expect(
      parseRawManagedPolicy(
        {
          requireSignIn: true,
          allowedOrgIds: ['org_acme'],
          disableUpdates: 'invalid',
          updateChannel: null,
          minimumVersion: 'not-a-version',
          updateDelayDays: 999
        },
        'macos-mdm'
      )
    ).toEqual({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        offlineGraceHours: DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
        source: 'macos-mdm'
      }
    })
  })
})

describe('evaluateManagedAuthGate', () => {
  const activePolicy: OrcaManagedPolicyLoadState = {
    status: 'active',
    policy: {
      requireSignIn: true,
      allowedOrgIds: ['org_acme'],
      ssoDomainHint: 'acme.com',
      offlineGraceHours: 72,
      source: 'macos-mdm'
    }
  }
  const now = 1_700_000_000_000

  it('returns undefined when device is unmanaged', () => {
    expect(evaluateManagedAuthGate({ status: 'none' }, { state: 'local' }, now)).toBeUndefined()
  })

  it('blocks fail-closed when managed policy is invalid', () => {
    const gate = evaluateManagedAuthGate(
      { status: 'invalid', source: 'linux-etc', error: 'corrupt json' },
      { state: 'connected' },
      now
    )
    expect(gate?.blocked).toBe(true)
    expect(gate?.reason).toBe('policy-invalid')
  })

  it('blocks signed-out, wrong-org, and expired-offline-grace sessions', () => {
    expect(evaluateManagedAuthGate(activePolicy, { state: 'local' }, now)?.reason).toBe(
      'sign-in-required'
    )

    expect(
      evaluateManagedAuthGate(
        activePolicy,
        {
          state: 'connected',
          cloud: {
            cloudProfileId: 'p1',
            userId: 'u1',
            email: 'user@gmail.com',
            activeOrgId: 'org_other',
            linkedAt: now
          },
          organizations: [{ orgId: 'org_other', name: 'Other' }],
          capabilities: { flags: {}, refreshedAt: now }
        },
        now
      )?.reason
    ).toBe('org-mismatch')

    expect(
      evaluateManagedAuthGate(
        activePolicy,
        {
          state: 'connected',
          cloud: {
            cloudProfileId: 'p1',
            userId: 'u1',
            email: 'alex@acme.com',
            activeOrgId: 'org_other',
            linkedAt: now
          },
          organizations: [
            { orgId: 'org_other', name: 'Other' },
            { orgId: 'org_acme', name: 'Acme' }
          ],
          capabilities: { flags: {}, refreshedAt: now }
        },
        now
      )
    ).toMatchObject({ blocked: true, reason: 'org-switch-required', suggestedOrgId: 'org_acme' })

    const futureAt = now + 10 * 60 * 1000
    expect(
      evaluateManagedAuthGate(
        activePolicy,
        {
          state: 'connected',
          cloud: {
            cloudProfileId: 'p1',
            userId: 'u1',
            email: 'user@acme.com',
            activeOrgId: 'org_acme',
            linkedAt: now
          },
          organizations: [{ orgId: 'org_acme', name: 'Acme' }],
          capabilities: { flags: {}, refreshedAt: futureAt }
        },
        now
      )?.reason
    ).toBe('offline-grace-expired')

    const expiredAt = now - 73 * 60 * 60 * 1000
    expect(
      evaluateManagedAuthGate(
        activePolicy,
        {
          state: 'connected',
          cloud: {
            cloudProfileId: 'p1',
            userId: 'u1',
            email: 'user@acme.com',
            activeOrgId: 'org_acme',
            linkedAt: expiredAt
          },
          organizations: [{ orgId: 'org_acme', name: 'Acme' }],
          capabilities: { flags: {}, refreshedAt: expiredAt }
        },
        now
      )?.reason
    ).toBe('offline-grace-expired')
  })

  it('allows compliant sessions within offline grace window', () => {
    const gate = evaluateManagedAuthGate(
      activePolicy,
      {
        state: 'connected',
        cloud: {
          cloudProfileId: 'p1',
          userId: 'u1',
          email: 'user@acme.com',
          activeOrgId: 'org_acme',
          linkedAt: now - 1000
        },
        organizations: [{ orgId: 'org_acme', name: 'Acme' }],
        capabilities: { flags: {}, refreshedAt: now - 60 * 60 * 1000 }
      },
      now
    )
    expect(gate).toMatchObject({ managed: true, blocked: false, source: 'macos-mdm' })
  })
})
