// One launch: proves the copy stays hidden, shows no keychain dialog, and that the main preload is installed.
import fs from 'node:fs'
import path from 'node:path'
import { completedOnboardingProfile } from '../../../config/scripts/performance/fleet-gate/fleet-gate-synthetic-seed.mjs'
import { launchRigApp } from './rig-app.mjs'
import { newWindowsSince, onScreenWindows } from './rig-onscreen-windows.mjs'

const workRoot = process.argv[2]
const userDataDir = path.join(workRoot, 'smoke-user-data')
fs.rmSync(userDataDir, { recursive: true, force: true })
fs.mkdirSync(userDataDir, { recursive: true })
fs.writeFileSync(
  path.join(userDataDir, 'orca-data.json'),
  JSON.stringify(completedOnboardingProfile())
)
const baseline = onScreenWindows()
const appeared = []
const watch = setInterval(() => appeared.push(...newWindowsSince(baseline)), 1000)
const rig = await launchRigApp({
  userDataDir,
  outDir: path.join(workRoot, 'smoke-out'),
  label: 'smoke',
  spans: true,
  pidLog: path.join(workRoot, 'pids.ndjson')
})
try {
  await new Promise((r) => setTimeout(r, 20_000))
  const main = await rig.app.evaluate(({ BrowserWindow }) => ({
    rig: Boolean(globalThis.__offmainRig),
    spansOn: globalThis.__offmainRig?.spansOn ?? null,
    windows: BrowserWindow.getAllWindows().map((w) => ({
      visible: w.isVisible(),
      focused: w.isFocused()
    })),
    home: process.getBuiltinModule('node:os').homedir(),
    nodeOptions: process.env.NODE_OPTIONS ?? null
  }))
  console.log(
    JSON.stringify(
      { main, appPid: rig.child.pid, daemons: rig.daemonPids(), startup: rig.startup.slice(0, 40) },
      null,
      1
    )
  )
} finally {
  clearInterval(watch)
  appeared.push(...newWindowsSince(baseline))
  await rig.close()
  const unique = [...new Map(appeared.map((w) => [`${w.pid}\t${w.owner}\t${w.name}`, w])).values()]
  console.log('NEW_ON_SCREEN_WINDOWS', JSON.stringify(unique))
}
