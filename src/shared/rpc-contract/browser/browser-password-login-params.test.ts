import { describe, expect, it } from 'vitest'
import { BrowserPasswordLogin, BrowserPasswordLogins } from './browser-password-login-params'

describe('browser password login params', () => {
  it('accepts a page and an optional entry, username and submit', () => {
    expect(BrowserPasswordLogin.safeParse({ page: 'p1', entry: 'e1', submit: true }).success).toBe(
      true
    )
    expect(BrowserPasswordLogins.safeParse({ page: 'p1', worktree: 'w' }).success).toBe(true)
  })

  it('requires --page', () => {
    expect(BrowserPasswordLogin.safeParse({ submit: true }).success).toBe(false)
    expect(BrowserPasswordLogins.safeParse({}).success).toBe(false)
  })

  it('refuses any value-carrying key instead of dropping it', () => {
    expect(BrowserPasswordLogin.safeParse({ page: 'p1', password: 'made-up' }).success).toBe(false)
    expect(BrowserPasswordLogin.safeParse({ page: 'p1', value: 'made-up' }).success).toBe(false)
    expect(BrowserPasswordLogins.safeParse({ page: 'p1', password: 'made-up' }).success).toBe(false)
  })
})
