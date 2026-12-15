import { describe, expect, it } from 'vitest'
import {
  parseWslHostsPolicy,
  wslHostsPolicyAutoMove,
  wslHostsPolicyBridgeOfflineRollout,
  wslHostsPolicyDecidesAutoMove,
  wslHostsPolicyState
} from './wsl-hosts-policy'
import {
  WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT,
  wslMoveAutoMovesBridgeProjects
} from '../../wsl-move/wsl-move-rollout-stage'

function autoMoveOf(fields: Record<string, unknown>) {
  const parsed = parseWslHostsPolicy(
    JSON.stringify({ version: 1, revision: 3, wslHosts: 'allow', ...fields })
  )
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return wslHostsPolicyAutoMove(parsed.policy)
}

describe('the WSL hosts policy Stage 2 field', () => {
  it('reads as the code’s rollout when no policy is cached', () => {
    expect(wslHostsPolicyAutoMove(null)).toBe(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
    expect(wslHostsPolicyDecidesAutoMove(null)).toBe(false)
  })

  it('reads as the code’s rollout in a policy from before the field', () => {
    expect(autoMoveOf({})).toBe(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
  })

  it('never reads the legacy autoMove field, which builds that can boot a stopping distro obey', () => {
    expect(autoMoveOf({ autoMove: true })).toBe(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
    expect(autoMoveOf({ autoMove: 100, autoMoveStage2Hardened: false })).toBe(false)
  })

  it('never reads autoMoveStage2, which builds without the Stage 2 hardening obey', () => {
    expect(autoMoveOf({ autoMoveStage2: true })).toBe(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
    expect(autoMoveOf({ autoMoveStage2: 100 })).toBe(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
    expect(autoMoveOf({ autoMoveStage2: true, autoMoveStage2Hardened: false })).toBe(false)
    expect(autoMoveOf({ autoMoveStage2: false, autoMoveStage2Hardened: 25 })).toBe(25)
  })

  it('reads on, off and a rollout percent', () => {
    expect(autoMoveOf({ autoMoveStage2Hardened: true })).toBe(true)
    expect(autoMoveOf({ autoMoveStage2Hardened: false })).toBe(false)
    expect(autoMoveOf({ autoMoveStage2Hardened: 25 })).toBe(25)
  })

  it('reads a value it cannot use as the code’s rollout, without dropping the rest of the policy', () => {
    for (const autoMoveStage2Hardened of ['yes', 150, -1, null]) {
      expect(autoMoveOf({ autoMoveStage2Hardened })).toBe(WSL_MOVE_STAGE2_DEFAULT_ROLLOUT_PERCENT)
    }
    const parsed = parseWslHostsPolicy(
      JSON.stringify({
        version: 1,
        revision: 3,
        wslHosts: 'block',
        autoMoveStage2Hardened: 'later'
      })
    )
    expect(parsed.ok && wslHostsPolicyState(parsed.policy)).toBe('block')
  })

  it('is off under a block, whatever autoMoveStage2Hardened says', () => {
    const parsed = parseWslHostsPolicy(
      JSON.stringify({ version: 1, revision: 3, wslHosts: 'block', autoMoveStage2Hardened: true })
    )
    expect(parsed.ok && wslHostsPolicyAutoMove(parsed.policy)).toBe(false)
    expect(parsed.ok && wslHostsPolicyDecidesAutoMove(parsed.policy)).toBe(true)
    // Without the field too: a block never falls back to the code's rollout.
    const bare = parseWslHostsPolicy(JSON.stringify({ version: 1, revision: 3, wslHosts: 'block' }))
    expect(bare.ok && wslHostsPolicyAutoMove(bare.policy)).toBe(false)
    expect(bare.ok && wslHostsPolicyDecidesAutoMove(bare.policy)).toBe(true)
  })

  it('lets a policy that names Stage 2 decide it, over the code’s rollout', () => {
    const parsed = parseWslHostsPolicy(
      JSON.stringify({ version: 1, revision: 3, wslHosts: 'allow', autoMoveStage2Hardened: 50 })
    )
    expect(parsed.ok && wslHostsPolicyAutoMove(parsed.policy)).toBe(50)
    expect(parsed.ok && wslHostsPolicyDecidesAutoMove(parsed.policy)).toBe(true)
  })
})

describe('wslMoveAutoMovesBridgeProjects', () => {
  it('follows on and off whatever the bucket', () => {
    expect(wslMoveAutoMovesBridgeProjects(true, null)).toBe(true)
    expect(wslMoveAutoMovesBridgeProjects(false, 0)).toBe(false)
  })

  it('takes installs whose bucket is below the percent', () => {
    expect(wslMoveAutoMovesBridgeProjects(25, 24)).toBe(true)
    expect(wslMoveAutoMovesBridgeProjects(25, 25)).toBe(false)
    expect(wslMoveAutoMovesBridgeProjects(0, 0)).toBe(false)
  })

  it('leaves an install without a bucket out until the rollout reaches everyone', () => {
    expect(wslMoveAutoMovesBridgeProjects(99, null)).toBe(false)
    expect(wslMoveAutoMovesBridgeProjects(100, null)).toBe(true)
  })
})

describe('the WSL hosts policy bridgeOffline field', () => {
  function offlineOf(fields: Record<string, unknown>): number | null {
    const parsed = parseWslHostsPolicy(
      JSON.stringify({ version: 1, revision: 4, wslHosts: 'allow', ...fields })
    )
    if (!parsed.ok) {
      throw new Error(parsed.error)
    }
    return wslHostsPolicyBridgeOfflineRollout(parsed.policy)
  }

  it('leaves it to the code with no policy, one from before the field, or an unreadable value', () => {
    expect(wslHostsPolicyBridgeOfflineRollout(null)).toBeNull()
    expect(offlineOf({})).toBeNull()
    for (const bridgeOffline of ['yes', 1, null]) {
      expect(offlineOf({ bridgeOffline })).toBeNull()
    }
  })

  it('decides it when named, and a block turns it off', () => {
    expect(offlineOf({ bridgeOffline: true })).toBe(100)
    expect(offlineOf({ bridgeOffline: false })).toBe(0)
    expect(offlineOf({ wslHosts: 'block', bridgeOffline: true })).toBe(0)
    expect(offlineOf({ wslHosts: 'block' })).toBe(0)
  })
})
