import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createElectronHomeIsolation } from './electron-home-isolation'

let root = ''
afterEach(() => rmSync(root, { recursive: true, force: true }))

// A test app that reaches these signs in as the developer.
it.skipIf(process.platform === 'win32')(
  'keeps the real login and real agent programs away from a test app',
  () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-home-isolation-')))
    const program = (dir: string, name: string, says: string): void => {
      mkdirSync(join(root, dir), { recursive: true })
      writeFileSync(join(root, dir, name), `#!/bin/sh\necho ${says}\n`, { mode: 0o755 })
    }
    program('machine', 'claude', 'real')
    program('machine', 'agy', 'real')
    program('machine', 'machine-tool', 'tool')
    program('stand-ins', 'claude', 'stand-in')
    const machinePath = `${join(root, 'machine')}:/usr/bin:/bin`

    const { env, isolatedHome } = createElectronHomeIsolation({
      inheritedEnv: {
        PATH: machinePath,
        XDG_RUNTIME_DIR: '/run/user/1000',
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
        XDG_DATA_HOME: '/home/dev/.local/share',
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'safe.directory',
        GIT_CONFIG_VALUE_0: '*',
        ANTHROPIC_API_KEY: 'real',
        CLAUDE_CODE_OAUTH_TOKEN: 'real',
        OPENAI_API_KEY: 'real',
        GEMINI_API_KEY: 'real',
        XAI_API_KEY: 'real',
        GH_TOKEN: 'real',
        GITHUB_TOKEN: 'real'
      },
      launchEnv: {
        PATH: `${join(root, 'stand-ins')}:${machinePath}`,
        OPENAI_API_KEY: 'set by the spec'
      },
      extraEnv: {},
      userDataDir: join(root, 'profile')
    })

    expect(isolatedHome).toBe(join(root, 'profile', 'home'))
    expect(env.XDG_DATA_HOME).toBeUndefined()
    expect(Object.values(env)).not.toContain('real')
    expect(env.GIT_CONFIG_KEY_0).toBe('safe.directory')
    expect(env.OPENAI_API_KEY).toBe('set by the spec')
    if (process.platform === 'linux') {
      // Not in the profile either: another app may still use the display cookie in here.
      expect(env.XDG_RUNTIME_DIR).toBe(join(tmpdir(), `orca-test-runtime-${process.getuid!()}`))
      expect(env.DBUS_SESSION_BUS_ADDRESS).toBe(`unix:path=${env.XDG_RUNTIME_DIR}/no-session-bus`)
    }
    const run = (path: string, setup = ''): string =>
      execFileSync('/bin/sh', ['-c', `${setup}claude; machine-tool; command -v agy || echo none`], {
        env: { ...env, PATH: path },
        encoding: 'utf8'
      })
    const login = '. "$HOME/.profile"; '
    expect(run(env.PATH!)).toBe('stand-in\ntool\nnone\n')
    expect(run(env.PATH!, login)).toBe('stand-in\ntool\nnone\n')
    // What a login shell does: /etc/profile puts the machine's folders back.
    expect(run(`${join(root, 'stand-ins')}:${machinePath}`, login)).toBe('stand-in\ntool\nnone\n')
  }
)

// A test app that follows these reads and writes the developer's real agent folders.
it('drops inherited agent homes from a test app', () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-home-isolation-')))
  const toolsPath = join(root, 'tools')

  const { env } = createElectronHomeIsolation({
    inheritedEnv: {
      PATH: toolsPath,
      HERMES_HOME: '/home/dev/.hermes',
      DSH_HOME: '/home/dev/.dsh',
      COPILOT_HOME: '/home/dev/.copilot',
      GROK_HOME: '/home/dev/.grok',
      QODER_CONFIG_DIR: '/home/dev/.qoder',
      QWEN_HOME: '/home/dev/.qwen',
      OPENCODE_CONFIG_DIR: '/home/dev/.opencode',
      ORCA_OPENCODE_SOURCE_CONFIG_DIR: '/home/dev/.opencode'
    },
    launchEnv: {},
    extraEnv: {},
    userDataDir: join(root, 'profile')
  })

  expect(Object.entries(env).filter(([, value]) => value.startsWith('/home/dev/'))).toEqual([])
  expect(env.PATH).toBe(toolsPath)
})
