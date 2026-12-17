import { describe, expect, it } from 'vitest'
import { evaluateManagedAuthGate } from './orca-managed-auth-gate'
import {
  DEFAULT_MANAGED_OFFLINE_GRACE_HOURS,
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
    expect(parseRawManagedPolicy({ requireSignIn: false }, 'linux-etc').status).toBe('none')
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

  it('fails closed on contradictory or malformed policies', () => {
    for (const policy of [
      { disableOrcaCloud: true, requireSignIn: true },
      { disableOrcaCloud: true, allowedOrgIds: ['org_acme'] },
      { disableBots: true, DisableBots: false },
      { requireSignIn: true, RequireSignIn: true },
      { disableRemoteControl: 'false' },
      { disableTelemetry: 'true' },
      { disableBrowserDataImport: null }
    ]) {
      expect(parseRawManagedPolicy(policy, 'linux-etc').status).toBe('invalid')
    }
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

  it('activates the agent group alone and never treats a partial group as unmanaged', () => {
    const group = {
      allowedAgents: ['claude', 'codex'],
      allowedPermissionModes: ['auto', 'ask'],
      defaultPermissionMode: 'ask'
    }
    expect(parseRawManagedPolicy(group, 'macos-mdm')).toMatchObject({
      status: 'active',
      policy: { agentPolicy: group, requireSignIn: false }
    })
    expect(parseRawManagedPolicy({ AllowedAgents: [] }, 'windows-registry')).toMatchObject({
      status: 'active',
      policy: { agentPolicy: { allowedAgents: [], allowedPermissionModes: [] } }
    })
    for (const policy of [
      { allowedAgents: ['claude'] },
      { allowedPermissionModes: ['ask'] },
      { defaultPermissionMode: 'ask' },
      { ...group, allowedAgents: [] },
      { ...group, allowedAgents: 'codex' },
      { ...group, allowedAgents: ['claude', 'other'] },
      { ...group, allowedPermissionModes: [] },
      { ...group, allowedPermissionModes: ['ask', 'own'] },
      { ...group, allowedPermissionModes: ['auto'] },
      { ...group, defaultPermissionMode: null }
    ]) {
      expect(parseRawManagedPolicy(policy, 'macos-mdm').status).toBe('invalid')
    }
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
    ).toEqual({ status: 'none', source: 'linux-etc' })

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
