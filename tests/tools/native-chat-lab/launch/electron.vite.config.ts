// The real dev config plus the lab's panel. Production builds never load this file.
import { homedir } from 'node:os'
import path from 'node:path'
import { defineConfig } from 'electron-vite'
import { createDevServeConfig } from '../../../../config/build-plugins/dev-serve-config'
import { detachedDesktopSession } from '../../../../config/scripts/test-runtime/environment/detached-desktop-session.mjs'
import { electronViteConfig } from '../../../../electron.vite.config'
import { readLabLaunch } from './lab-config'
import { createLabHubPlugin } from './lab-hub-plugin'
import { writeLabProfile } from './lab-profile'

const launch = readLabLaunch(process.env)
delete process.env.ORCA_CHAT_LAB
writeLabProfile(launch)

// Electron inherits this process's environment, so it never sees the real home or the agents installed in it.
const realHome = homedir()
const agentsDir = path.dirname(launch.commands.claude)
Object.assign(process.env, {
  ...detachedDesktopSession(process.env, launch.home),
  PATH: (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter((folder) => folder === agentsDir || !folder.startsWith(realHome + path.sep))
    .join(path.delimiter),
  HOME: launch.home,
  USERPROFILE: launch.home,
  ...(process.platform === 'darwin' ? { ORCA_DISABLE_MACOS_LOGIN_SHELL: '1' } : {}),
  ELECTRON_CLI_ARGS: JSON.stringify(
    process.platform === 'darwin' ? ['--password-store=basic', '--use-mock-keychain'] : []
  )
})

const { renderer } = electronViteConfig
if (!renderer || typeof renderer === 'function') {
  throw new Error('The lab needs a plain renderer config to add its panel to.')
}

export default defineConfig(
  createDevServeConfig({
    ...electronViteConfig,
    renderer: { ...renderer, plugins: [createLabHubPlugin(launch), ...(renderer.plugins ?? [])] }
  })
)
