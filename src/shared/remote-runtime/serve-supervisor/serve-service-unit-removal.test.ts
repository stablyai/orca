import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listInstalledServeServiceUnits, type ServeServiceRun } from './serve-service-unit-removal'

function managerReply(directory: string): string {
  return JSON.stringify({ type: 'as', data: [`${directory}.control`, directory] })
}

function fixture(): { root: string; home: string; fallback: string } {
  const root = mkdtempSync(join('/var/tmp', 'orca-uninstall-units-'))
  const home = join(root, 'home')
  return { root, home, fallback: join(home, '.config', 'systemd', 'user') }
}

describe.skipIf(process.platform !== 'linux')('serve service unit discovery', () => {
  it('finds installed units in the user manager persistent directory', async () => {
    const { root, home } = fixture()
    try {
      const managerDir = join(root, 'manager config', 'systemd', 'user')
      mkdirSync(managerDir, { recursive: true })
      writeFileSync(join(managerDir, 'orca-serve.service'), '[Unit]\n')
      writeFileSync(join(managerDir, 'orca-serve-deadbeef.service'), '[Unit]\n')
      writeFileSync(join(managerDir, 'unrelated.service'), '[Unit]\n')
      const run: ServeServiceRun = async (program) => ({
        code: program === 'busctl' ? 0 : 1,
        out: managerReply(managerDir)
      })

      const units = await listInstalledServeServiceUnits('linux', home, {
        runtimeDir: join(root, 'runtime'),
        run
      })

      expect(units.map((unit) => unit.name).sort()).toEqual([
        'orca-serve-deadbeef.service',
        'orca-serve.service'
      ])
      expect(units.every((unit) => unit.unitPath.startsWith(managerDir))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('falls back to the previous directory when UnitPath is unavailable', async () => {
    const { root, home, fallback } = fixture()
    try {
      mkdirSync(fallback, { recursive: true })
      writeFileSync(join(fallback, 'orca-serve.service'), '[Unit]\n')

      const units = await listInstalledServeServiceUnits('linux', home, {
        run: async () => ({ code: 1, out: 'No session bus' })
      })

      expect(units).toEqual([
        {
          manager: 'systemd',
          name: 'orca-serve.service',
          unitPath: join(fallback, 'orca-serve.service')
        }
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not select a persistent-looking directory inside XDG_RUNTIME_DIR', async () => {
    const { root, home, fallback } = fixture()
    try {
      const runtimeDir = join(root, 'runtime')
      const nested = join(runtimeDir, 'config', 'systemd', 'user')
      mkdirSync(nested, { recursive: true })
      mkdirSync(fallback, { recursive: true })
      writeFileSync(join(nested, 'orca-serve.service'), '[Unit]\n')
      writeFileSync(join(fallback, 'orca-serve.service'), '[Unit]\n')

      const units = await listInstalledServeServiceUnits('linux', home, {
        runtimeDir,
        run: async () => ({ code: 0, out: managerReply(nested) })
      })

      expect(units.map((unit) => unit.unitPath)).toEqual([join(fallback, 'orca-serve.service')])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('does not select XDG_RUNTIME_DIR itself through a persistent-looking sibling .control', async () => {
    const { root, home, fallback } = fixture()
    try {
      const runtimeDir = join(root, 'session', 'systemd', 'user')
      mkdirSync(runtimeDir, { recursive: true })
      mkdirSync(fallback, { recursive: true })
      writeFileSync(join(runtimeDir, 'orca-serve.service'), '[Unit]\n')
      writeFileSync(join(fallback, 'orca-serve.service'), '[Unit]\n')

      const units = await listInstalledServeServiceUnits('linux', home, {
        runtimeDir,
        run: async () => ({ code: 0, out: managerReply(runtimeDir) })
      })

      expect(units.map((unit) => unit.unitPath)).toEqual([join(fallback, 'orca-serve.service')])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
