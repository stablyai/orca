import path from 'node:path'

// An allowlist, so no API key, agent home or outer Orca session can reach the lab.
const KEPT = new Set([
  'APPDATA',
  'COMSPEC',
  'DISPLAY',
  'HOME',
  'HOMEDRIVE',
  'HOMEPATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LOCALAPPDATA',
  'LOGNAME',
  'NUMBER_OF_PROCESSORS',
  'ORCA_BACKGROUND_LAUNCH',
  'ORCA_DEV_BUNDLED',
  'ORCA_DEV_RENDERER_PORT',
  'OS',
  'PATHEXT',
  'PROCESSOR_ARCHITECTURE',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'REMOTE_DEBUGGING_PORT',
  'SHELL',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'TERM',
  'TMP',
  'TMPDIR',
  'TZ',
  'USER',
  'USERNAME',
  'USERPROFILE',
  'WAYLAND_DISPLAY',
  'WINDIR',
  'XAUTHORITY',
  'XDG_RUNTIME_DIR',
  'XDG_SESSION_TYPE'
])

/** The dev runner's environment. The config swaps HOME for `lab.home` before Electron starts. */
export function labChildEnv({ binDir, userDataPath, lab }) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => KEPT.has(key.toUpperCase()))
  )
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH'
  env[pathKey] = [binDir, process.env[pathKey]].filter(Boolean).join(path.delimiter)
  return {
    ...env,
    // Optional dev extras the lab never uses.
    ORCA_SKIP_DEV_WEB_PREPARE: '1',
    ORCA_DEV_USER_DATA_PATH: userDataPath,
    ORCA_DEV_INSTANCE_KEY: userDataPath,
    ORCA_DEV_INSTANCE_LABEL: 'Native Chat Lab',
    ORCA_DEV_DOCK_TITLE: 'Orca: Native Chat Lab',
    // Unbundled modules give React Refresh for every chat file, and let the lab inject its panel.
    ORCA_DEV_BUNDLED: process.env.ORCA_DEV_BUNDLED ?? '0',
    ORCA_CHAT_LAB: JSON.stringify(lab)
  }
}
