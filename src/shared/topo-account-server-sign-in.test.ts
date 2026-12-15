import { describe, expect, it } from 'vitest'
import { isTopoCloudSignInPage, topoCloudSignInPagePrefix } from './topo-account-server-sign-in'

describe('isTopoCloudSignInPage', () => {
  it('accepts only Topo Cloud pages when no self-hosted cloud is baked in', () => {
    expect(isTopoCloudSignInPage('https://cloud.topolabs.app/server-sign-in', null)).toBe(true)
    expect(isTopoCloudSignInPage('https://cloud.topolabs.app.evil.test/', null)).toBe(false)
    expect(isTopoCloudSignInPage('https://cloud.example.test/server-sign-in', null)).toBe(false)
  })

  it('accepts only the baked self-hosted cloud when one is set', () => {
    const baked = 'https://cloud.example.test/'
    expect(topoCloudSignInPagePrefix(baked)).toBe('https://cloud.example.test/')
    expect(isTopoCloudSignInPage('https://cloud.example.test/server-sign-in', null, baked)).toBe(
      true
    )
    expect(isTopoCloudSignInPage('https://cloud.example.test.evil.test/', null, baked)).toBe(false)
    expect(isTopoCloudSignInPage('https://cloud.topolabs.app/server-sign-in', null, baked)).toBe(
      false
    )
  })

  it('falls back to Topo Cloud for a baked value that is not an https origin', () => {
    for (const baked of ['http://cloud.example.test', 'https://cloud.example.test/path', '']) {
      expect(topoCloudSignInPagePrefix(baked)).toBe('https://cloud.topolabs.app/')
    }
  })
})
