import { afterEach, describe, expect, it } from 'vitest'
import { addWslEnvKeys } from './wsl-env'

const ORIGINAL_WSLENV = process.env.WSLENV

afterEach(() => {
  if (ORIGINAL_WSLENV === undefined) {
    delete process.env.WSLENV
  } else {
    process.env.WSLENV = ORIGINAL_WSLENV
  }
})

describe('addWslEnvKeys', () => {
  it('preserves and collapses case-variant WSLENV keys without leaking process.env', () => {
    process.env.WSLENV = 'PROCESS_ONLY/u'
    const env: Record<string, string | undefined> = { WslEnv: 'EXISTING/u' }

    addWslEnvKeys(env, ['GIT_SSH_COMMAND', 'EXISTING'])

    expect(env).toEqual({ WSLENV: 'EXISTING/u:GIT_SSH_COMMAND' })
    expect(Object.keys(env)).toEqual(['WSLENV'])
  })

  it('merges duplicate case-variant keys and respects explicit empty WSLENV', () => {
    process.env.WSLENV = 'PROCESS_ONLY/u'
    const merged: Record<string, string | undefined> = {
      wslenv: 'FIRST/p:DUP/u',
      WSLENV: 'DUP/l:SECOND'
    }
    addWslEnvKeys(merged, ['THIRD', 'SECOND/u'])
    expect(merged).toEqual({ WSLENV: 'FIRST/p:DUP/u:SECOND:THIRD' })

    const cleared: Record<string, string | undefined> = { WslEnv: '' }
    addWslEnvKeys(cleared, ['GITLAB_HOST'])
    expect(cleared).toEqual({ WSLENV: 'GITLAB_HOST' })
  })
})
