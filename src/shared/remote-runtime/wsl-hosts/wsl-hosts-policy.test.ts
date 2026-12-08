import { describe, expect, it } from 'vitest'
import {
  parseWslHostsPolicy,
  wslHostsPolicyAutoMove,
  wslHostsPolicyState
} from './wsl-hosts-policy'
import { wslMoveAutoMovesBridgeProjects } from '../../wsl-move/wsl-move-rollout-stage'

function autoMoveOf(fields: Record<string, unknown>) {
  const parsed = parseWslHostsPolicy(
    JSON.stringify({ version: 1, revision: 3, wslHosts: 'allow', ...fields })
  )
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  return wslHostsPolicyAutoMove(parsed.policy)
}

describe('the WSL hosts policy autoMove field', () => {
  it('reads as off when no policy is cached', () => {
    expect(wslHostsPolicyAutoMove(null)).toBe(false)
  })

  it('reads as off in a policy from before the field', () => {
    expect(autoMoveOf({})).toBe(false)
  })

  it('reads on, off and a rollout percent', () => {
    expect(autoMoveOf({ autoMove: true })).toBe(true)
    expect(autoMoveOf({ autoMove: false })).toBe(false)
    expect(autoMoveOf({ autoMove: 25 })).toBe(25)
  })

  it('reads a value it cannot use as off, without dropping the rest of the policy', () => {
    for (const autoMove of ['yes', 150, -1, null]) {
      expect(autoMoveOf({ autoMove })).toBe(false)
    }
    const parsed = parseWslHostsPolicy(
      JSON.stringify({ version: 1, revision: 3, wslHosts: 'block', autoMove: 'later' })
    )
    expect(parsed.ok && wslHostsPolicyState(parsed.policy)).toBe('block')
  })

  it('is off under a block, whatever autoMove says', () => {
    const parsed = parseWslHostsPolicy(
      JSON.stringify({ version: 1, revision: 3, wslHosts: 'block', autoMove: true })
    )
    expect(parsed.ok && wslHostsPolicyAutoMove(parsed.policy)).toBe(false)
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
