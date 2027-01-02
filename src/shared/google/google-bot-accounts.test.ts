import { describe, expect, it } from 'vitest'
import { botGoogleAccess, botGoogleDefault, botMayUseGoogleAccount } from './google-bot-accounts'
import { googleSetupTurnOn } from './google-setup-card-view'

describe('a bot’s Google accounts', () => {
  it('reads Google on with no list (saved before accounts could be chosen) as every account', () => {
    const access = botGoogleAccess({ google: true })
    expect(access).toEqual({ kind: 'all' })
    expect(botMayUseGoogleAccount(access, 'signed-in-later@example.com')).toBe(true)
    expect(botGoogleDefault(access, { email: 'Me@Work.com' })).toEqual({ email: 'me@work.com' })
  })

  it('limits a listed bot to its accounts, case-insensitively, and nothing while off', () => {
    const access = botGoogleAccess({ google: true, googleAccounts: ['me@gmail.com'] })
    expect(botMayUseGoogleAccount(access, 'ME@gmail.com')).toBe(true)
    expect(botMayUseGoogleAccount(access, 'me@work.com')).toBe(false)
    const off = botGoogleAccess({ google: false, googleAccounts: ['me@gmail.com'] })
    expect(botMayUseGoogleAccount(off, 'me@gmail.com')).toBe(false)
    expect(botGoogleDefault(off, { email: 'me@gmail.com' })).toEqual({ email: null })
  })

  it('keeps an unreadable default unreadable unless the bot has a single account', () => {
    const unreadable = { unreadable: 'Keychain denied.' }
    expect(botGoogleDefault(botGoogleAccess({ google: true }), unreadable)).toEqual(unreadable)
    const two = botGoogleAccess({ google: true, googleAccounts: ['a@x.com', 'b@x.com'] })
    expect(botGoogleDefault(two, unreadable)).toEqual(unreadable)
    const one = botGoogleAccess({ google: true, googleAccounts: ['A@x.com'] })
    expect(botGoogleDefault(one, unreadable)).toEqual({ email: 'a@x.com' })
  })

  it('turns on only the account a setup is for, never another signed in on the host', () => {
    const accounts = [
      { email: 'New@x.com', connectedAt: 2, status: 'connected' },
      { email: 'old@x.com', connectedAt: 1, status: 'connected' },
      { email: 'ended@x.com', connectedAt: 0, status: 'reconnect' }
    ]
    const off = botGoogleAccess({ google: false })
    const some = botGoogleAccess({ google: true, googleAccounts: ['old@x.com'] })
    const justNew = { accounts: ['new@x.com'], basedOn: { on: false } }
    expect(googleSetupTurnOn({ account: 'new@x.com' }, off, accounts, true)).toEqual(justNew)
    expect(googleSetupTurnOn({}, off, accounts, true)).toEqual(justNew)
    expect(googleSetupTurnOn({}, some, accounts, true)).toEqual({
      accounts: ['old@x.com', 'new@x.com'],
      basedOn: { on: true, accounts: ['old@x.com'] }
    })
    expect(googleSetupTurnOn({}, { kind: 'all' }, accounts, true)).toEqual({})
    expect(googleSetupTurnOn({}, off, accounts, false)).toEqual({})
    expect(googleSetupTurnOn({ account: 'gone@x.com' }, off, accounts, true)).toBeNull()
    expect(googleSetupTurnOn({ account: 'ended@x.com' }, off, accounts, true)).toBeNull()
    expect(googleSetupTurnOn({}, off, [], true)).toBeNull()
  })
})
