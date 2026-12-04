import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { ElectronApplication } from '@stablyai/playwright-test'

export type ProcessMemoryEntry = {
  readonly pid: number
  readonly type: string
  readonly windowKeys: readonly string[]
  readonly rssMb: number
  readonly privateMb: number
  readonly pssMb: number
}

export type MemorySnapshot = {
  readonly totalRssMb: number
  readonly totalPssMb: number
  readonly totalPrivateMb: number
  readonly procs: readonly ProcessMemoryEntry[]
}

const round1 = (value: number): number => Math.round(value * 10) / 10

function readLinuxSmapsRollupMb(pid: number): { privateMb: number; pssMb: number } | null {
  try {
    const text = readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8')
    const kb = (field: string): number => {
      const match = new RegExp(`^${field}:\\s+(\\d+)`, 'm').exec(text)
      return match ? Number(match[1]) : 0
    }
    const pssKb = kb('Pss')
    if (pssKb <= 0) {
      return null
    }
    const swapPssKb = kb('SwapPss')
    const privateKb = kb('Private_Dirty') + kb('Private_Clean') + swapPssKb
    return {
      privateMb: round1(privateKb / 1024),
      pssMb: round1((pssKb + swapPssKb) / 1024)
    }
  } catch {
    return null
  }
}

function readMacFootprintMb(pid: number): number | null {
  try {
    const text = execFileSync('footprint', ['-p', String(pid)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const match = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/.exec(text)
    if (!match) {
      return null
    }
    const scale = match[2] === 'KB' ? 1 / 1024 : match[2] === 'GB' ? 1024 : 1
    return round1(Number(match[1]) * scale)
  } catch {
    return null
  }
}

export async function sampleProcessMemory(app: ElectronApplication): Promise<MemorySnapshot> {
  const raw = await app.evaluate(async ({ app: electronApp, BrowserWindow }) => {
    const windows = await Promise.all(
      BrowserWindow.getAllWindows()
        .filter((win) => !win.isDestroyed())
        .map(async (win) => {
          const key = await win.webContents
            .executeJavaScript('window.api?.ownership?.windowKey ?? "main"')
            .catch(() => 'unknown')
          return {
            pid: win.webContents.getOSProcessId(),
            windowKey: typeof key === 'string' ? key : 'unknown'
          }
        })
    )
    const metrics = electronApp.getAppMetrics().map((metric) => ({
      pid: metric.pid,
      type: metric.type,
      workingSetKb: metric.memory.workingSetSize
    }))
    return { windows, metrics }
  })

  const keysByPid = new Map<number, string[]>()
  for (const win of raw.windows) {
    const list = keysByPid.get(win.pid) ?? []
    list.push(win.windowKey)
    keysByPid.set(win.pid, list)
  }

  const procs: ProcessMemoryEntry[] = raw.metrics.map((metric) => {
    const rssMb = round1(metric.workingSetKb / 1024)
    if (process.platform === 'linux') {
      const rollup = readLinuxSmapsRollupMb(metric.pid)
      return {
        pid: metric.pid,
        type: metric.type,
        windowKeys: keysByPid.get(metric.pid) ?? [],
        rssMb,
        privateMb: rollup?.privateMb ?? rssMb,
        pssMb: rollup?.pssMb ?? rssMb
      }
    }
    if (process.platform === 'darwin') {
      const fpMb = readMacFootprintMb(metric.pid)
      return {
        pid: metric.pid,
        type: metric.type,
        windowKeys: keysByPid.get(metric.pid) ?? [],
        rssMb,
        privateMb: fpMb ?? rssMb,
        pssMb: fpMb ?? rssMb
      }
    }
    return {
      pid: metric.pid,
      type: metric.type,
      windowKeys: keysByPid.get(metric.pid) ?? [],
      rssMb,
      privateMb: rssMb,
      pssMb: rssMb
    }
  })

  return {
    totalRssMb: round1(procs.reduce((sum, entry) => sum + entry.rssMb, 0)),
    totalPssMb: round1(procs.reduce((sum, entry) => sum + entry.pssMb, 0)),
    totalPrivateMb: round1(procs.reduce((sum, entry) => sum + entry.privateMb, 0)),
    procs
  }
}
