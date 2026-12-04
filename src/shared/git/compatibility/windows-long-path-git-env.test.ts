import { describe, expect, it } from 'vitest'
import { applyWindowsLongPathGitEnv } from './windows-long-path-git-env'

const agentPane = { launchAgent: 'codex', platform: 'win32' as const }

describe('applyWindowsLongPathGitEnv', () => {
  it('adds the scalar parameters entry when the caller has none', () => {
    const env: NodeJS.ProcessEnv = {}

    expect(applyWindowsLongPathGitEnv(env, agentPane)).toBe(true)
    expect(env.GIT_CONFIG_PARAMETERS).toBe("'core.longpaths'='true'")
  })

  it('treats an empty parameters value as absent', () => {
    const env: NodeJS.ProcessEnv = { GIT_CONFIG_PARAMETERS: '' }

    expect(applyWindowsLongPathGitEnv(env, agentPane)).toBe(true)
    expect(env.GIT_CONFIG_PARAMETERS).toBe("'core.longpaths'='true'")
  })

  it('keeps a caller parameters value and appends to it', () => {
    const env: NodeJS.ProcessEnv = { GIT_CONFIG_PARAMETERS: "'user.name'='probe'" }

    expect(applyWindowsLongPathGitEnv(env, agentPane)).toBe(true)
    expect(env.GIT_CONFIG_PARAMETERS).toBe("'user.name'='probe' 'core.longpaths'='true'")
  })

  it('keeps an explicit user setting, including core.longpaths=false', () => {
    const env: NodeJS.ProcessEnv = { GIT_CONFIG_PARAMETERS: "'core.longpaths'='false'" }

    expect(applyWindowsLongPathGitEnv(env, agentPane)).toBe(true)
    expect(env.GIT_CONFIG_PARAMETERS).toBe("'core.longpaths'='false'")
  })

  it('is idempotent so repeated assembly cannot duplicate the entry', () => {
    const env: NodeJS.ProcessEnv = {}

    applyWindowsLongPathGitEnv(env, agentPane)
    applyWindowsLongPathGitEnv(env, agentPane)

    expect(env.GIT_CONFIG_PARAMETERS).toBe("'core.longpaths'='true'")
  })

  it('never touches the indexed protocol that agent scrubbers can corrupt', () => {
    const env: NodeJS.ProcessEnv = {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'probe'
    }

    expect(applyWindowsLongPathGitEnv(env, agentPane)).toBe(true)
    expect(env).toEqual({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'user.name',
      GIT_CONFIG_VALUE_0: 'probe',
      GIT_CONFIG_PARAMETERS: "'core.longpaths'='true'"
    })
  })

  it('only touches native Windows agent panes', () => {
    const shellEnv: NodeJS.ProcessEnv = {}
    const posixEnv: NodeJS.ProcessEnv = {}
    const wslEnv: NodeJS.ProcessEnv = {}

    expect(applyWindowsLongPathGitEnv(shellEnv, { platform: 'win32' })).toBe(false)
    expect(applyWindowsLongPathGitEnv(posixEnv, { launchAgent: 'codex', platform: 'darwin' })).toBe(
      false
    )
    expect(applyWindowsLongPathGitEnv(wslEnv, { ...agentPane, isWsl: true })).toBe(false)
    expect(shellEnv).toEqual({})
    expect(posixEnv).toEqual({})
    expect(wslEnv).toEqual({})
  })
})
