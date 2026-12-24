import { describe, expect, it } from 'vitest'
import {
  pairedWebServerSignInLine,
  pairedWebSignedOutNotice,
  serverSignInCommand
} from './paired-web-sign-in-copy'

describe('paired web Orca sign-in copy', () => {
  it('names the server and orca auth login', () => {
    expect(pairedWebServerSignInLine('build', serverSignInCommand('signed-out'))).toBe(
      'On build, run `orca auth login`.'
    )
    expect(pairedWebSignedOutNotice('build')).toBe(
      'build is signed out of Orca. On build, run `orca auth login`.'
    )
  })

  it('switches on a server still signed in with a sign-in Orca Cloud refuses', () => {
    expect(pairedWebServerSignInLine('build', serverSignInCommand('needs-sign-in'))).toBe(
      'On build, run `orca auth login --switch`.'
    )
  })
})
