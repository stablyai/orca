import { readdirSync, readFileSync } from 'node:fs'
import type { ElectronApplication } from '@stablyai/playwright-test'
import { sampleProcessMemory, type MemorySnapshot } from './multi-window-memory-probe'

export type MainProcessMemoryUsage = {
  readonly rssMb: number
  readonly heapTotalMb: number
  readonly heapUsedMb: number
  readonly externalMb: number
  readonly arrayBuffersMb: number
}

export type LinuxSmapsBreakdown = {
  readonly anonMb: number
  readonly heapMb: number
  readonly memfdMb: number
  readonly shmMb: number
  readonly sqliteMb: number
  readonly sharedLibMb: number
  readonly otherMb: number
  readonly largeAnonMappings: number
}

export type MainMemoryDiagnostics = {
  readonly mem: MemorySnapshot
  readonly mainPid: number
  readonly browserPssMb: number
  readonly browserPrivateMb: number
  readonly mainMemUsage: MainProcessMemoryUsage
  readonly activeResources: Readonly<Record<string, number>>
  readonly threads: Readonly<Record<string, number>>
  readonly smaps: LinuxSmapsBreakdown | null
}

export type HeapConstructorDelta = {
  readonly name: string
  readonly deltaCount: number
  readonly deltaSizeKb: number
}

const round1 = (value: number): number => Math.round(value * 10) / 10
const bytesToMb = (bytes: number): number => round1(bytes / (1024 * 1024))

function readLinuxThreads(pid: number): Record<string, number> {
  if (process.platform !== 'linux') {
    return {}
  }
  const counts: Record<string, number> = {}
  try {
    for (const tid of readdirSync(`/proc/${String(pid)}/task`)) {
      try {
        const comm =
          readFileSync(`/proc/${String(pid)}/task/${tid}/comm`, 'utf8').trim() || 'unknown'
        counts[comm] = (counts[comm] ?? 0) + 1
      } catch {
        // Thread exited while scanning.
      }
    }
  } catch {
    return {}
  }
  return counts
}

function readLinuxSmapsBreakdown(pid: number): LinuxSmapsBreakdown | null {
  if (process.platform !== 'linux') {
    return null
  }
  try {
    const text = readFileSync(`/proc/${String(pid)}/smaps`, 'utf8')
    const kb = { anon: 0, heap: 0, memfd: 0, shm: 0, sqlite: 0, sharedLib: 0, other: 0 }
    let largeAnonMappings = 0
    let cat: keyof typeof kb = 'anon'

    for (const line of text.split('\n')) {
      const header = /^[0-9a-f]+-[0-9a-f]+\s+\S+\s+[0-9a-f]+\s+\S+\s+\d+\s*(.*)$/.exec(line)
      if (header) {
        const p = header[1]?.trim() ?? ''
        cat =
          !p || p.startsWith('[anon')
            ? 'anon'
            : p === '[heap]'
              ? 'heap'
              : p.includes('memfd:')
                ? 'memfd'
                : p.includes('/dev/shm')
                  ? 'shm'
                  : p.includes('.sqlite') || p.includes('.db')
                    ? 'sqlite'
                    : p.includes('.so') || p.endsWith('.node')
                      ? 'sharedLib'
                      : 'other'
        continue
      }
      if (!line.startsWith('Pss:')) {
        continue
      }
      const pssKb = Number(line.slice(4).trim().split(/\s+/)[0] ?? 0)
      if (!Number.isFinite(pssKb) || pssKb <= 0) {
        continue
      }
      kb[cat] += pssKb
      if (cat === 'anon' && pssKb >= 4096) {
        largeAnonMappings += 1
      }
    }
    return {
      anonMb: round1(kb.anon / 1024),
      heapMb: round1(kb.heap / 1024),
      memfdMb: round1(kb.memfd / 1024),
      shmMb: round1(kb.shm / 1024),
      sqliteMb: round1(kb.sqlite / 1024),
      sharedLibMb: round1(kb.sharedLib / 1024),
      otherMb: round1(kb.other / 1024),
      largeAnonMappings
    }
  } catch {
    return null
  }
}

export async function forceMainGc(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    try {
      if (typeof globalThis.gc === 'function') {
        globalThis.gc()
        globalThis.gc()
        return
      }
      // Fallback when --js-flags=--expose-gc was not forwarded to main's V8 isolate.
      const v8Mod: unknown = require('node:v8')
      const vmMod: unknown = require('node:vm')
      const hasSetFlags = (
        value: unknown
      ): value is { setFlagsFromString: (flags: string) => void } =>
        Boolean(
          value &&
          typeof value === 'object' &&
          'setFlagsFromString' in value &&
          typeof value.setFlagsFromString === 'function'
        )
      const hasRunInNewContext = (
        value: unknown
      ): value is { runInNewContext: (code: string) => unknown } =>
        Boolean(
          value &&
          typeof value === 'object' &&
          'runInNewContext' in value &&
          typeof value.runInNewContext === 'function'
        )
      if (hasSetFlags(v8Mod) && hasRunInNewContext(vmMod)) {
        v8Mod.setFlagsFromString('--expose_gc')
        const gcFn = vmMod.runInNewContext('gc')
        if (typeof gcFn === 'function') {
          gcFn()
          gcFn()
        }
      }
    } catch {
      // GC hook unavailable in this runtime build.
    }
  })
}

export async function captureMainMemoryDiagnostics(
  app: ElectronApplication
): Promise<MainMemoryDiagnostics> {
  const mem = await sampleProcessMemory(app)
  const mainStats = await app.evaluate(() => {
    const usage = process.memoryUsage()
    const resources: Record<string, number> = {}
    for (const kind of process.getActiveResourcesInfo?.() ?? []) {
      resources[kind] = (resources[kind] ?? 0) + 1
    }
    return {
      pid: process.pid,
      usage: {
        rss: usage.rss,
        heapTotal: usage.heapTotal,
        heapUsed: usage.heapUsed,
        external: usage.external,
        arrayBuffers: usage.arrayBuffers
      },
      resources
    }
  })
  const browserProc = mem.procs.find((entry) => entry.type === 'Browser')
  return {
    mem,
    mainPid: mainStats.pid,
    browserPssMb: browserProc?.pssMb ?? 0,
    browserPrivateMb: browserProc?.privateMb ?? 0,
    mainMemUsage: {
      rssMb: bytesToMb(mainStats.usage.rss),
      heapTotalMb: bytesToMb(mainStats.usage.heapTotal),
      heapUsedMb: bytesToMb(mainStats.usage.heapUsed),
      externalMb: bytesToMb(mainStats.usage.external),
      arrayBuffersMb: bytesToMb(mainStats.usage.arrayBuffers)
    },
    activeResources: mainStats.resources,
    threads: readLinuxThreads(mainStats.pid),
    smaps: readLinuxSmapsBreakdown(mainStats.pid)
  }
}

export function summarizeDiag(diag: MainMemoryDiagnostics) {
  return {
    totalPssMb: diag.mem.totalPssMb,
    browserPssMb: diag.browserPssMb,
    browserPrivateMb: diag.browserPrivateMb,
    mainMemUsage: diag.mainMemUsage,
    activeResources: diag.activeResources,
    threads: diag.threads,
    smaps: diag.smaps,
    procs: diag.mem.procs.map((p) => ({
      type: p.type,
      win: p.windowKeys,
      pss: p.pssMb,
      priv: p.privateMb
    }))
  }
}

async function sampleMainHeapByConstructor(
  app: ElectronApplication
): Promise<Record<string, { count: number; sizeBytes: number }>> {
  return app.evaluate(async () => {
    const v8Mod: unknown = require('node:v8')
    const isRec = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object')
    const getSnap =
      isRec(v8Mod) && typeof v8Mod.getHeapSnapshot === 'function' ? v8Mod.getHeapSnapshot : null
    if (!getSnap) {
      return {}
    }
    const stream: unknown = getSnap.call(v8Mod)
    const isIter = (v: unknown): v is AsyncIterable<unknown> =>
      Boolean(isRec(v) && Symbol.asyncIterator in v)
    if (!isIter(stream)) {
      return {}
    }
    const chunks: Buffer[] = []
    for await (const chunk of stream) {
      if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk))
      }
    }
    const raw: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!isRec(raw) || !isRec(raw.snapshot) || !isRec(raw.snapshot.meta)) {
      return {}
    }
    const strArr = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
    const fields = strArr(raw.snapshot.meta.node_fields)
    const typeNames = strArr(
      Array.isArray(raw.snapshot.meta.node_types) ? raw.snapshot.meta.node_types[0] : []
    )
    const nodes = Array.isArray(raw.nodes)
      ? raw.nodes.filter((n): n is number => typeof n === 'number')
      : []
    const strings = strArr(raw.strings)
    const stride = fields.length
    if (stride === 0) {
      return {}
    }
    const [typeIdx, nameIdx, selfSizeIdx] = [
      fields.indexOf('type'),
      fields.indexOf('name'),
      fields.indexOf('self_size')
    ]
    const totals: Record<string, { count: number; sizeBytes: number }> = {}
    for (let i = 0; i < nodes.length; i += stride) {
      const nodeType = typeNames[nodes[i + typeIdx]!] ?? 'unknown'
      const rawName = strings[nodes[i + nameIdx]!] ?? ''
      const key = rawName ? `${nodeType}:${rawName}` : nodeType
      const size = nodes[i + selfSizeIdx] ?? 0
      const entry = totals[key]
      if (entry) {
        entry.count += 1
        entry.sizeBytes += size
      } else {
        totals[key] = { count: 1, sizeBytes: size }
      }
    }
    return totals
  })
}

export async function captureMainHeapDiffOnCycle(
  app: ElectronApplication,
  runCycle: () => Promise<void>
): Promise<HeapConstructorDelta[]> {
  await forceMainGc(app)
  const before = await sampleMainHeapByConstructor(app)
  await runCycle()
  await forceMainGc(app)
  const after = await sampleMainHeapByConstructor(app)
  const deltas: HeapConstructorDelta[] = []
  for (const [name, afterEntry] of Object.entries(after)) {
    const beforeEntry = before[name]
    const deltaSizeBytes = afterEntry.sizeBytes - (beforeEntry?.sizeBytes ?? 0)
    const deltaCount = afterEntry.count - (beforeEntry?.count ?? 0)
    if (deltaSizeBytes > 10_240 || deltaCount > 20) {
      deltas.push({ name, deltaCount, deltaSizeKb: round1(deltaSizeBytes / 1024) })
    }
  }
  return deltas.sort((a, b) => b.deltaSizeKb - a.deltaSizeKb).slice(0, 15)
}
