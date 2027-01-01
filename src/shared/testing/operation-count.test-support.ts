import fs from 'node:fs'
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { setImmediate as nextLoopTurn } from 'node:timers/promises'
import { expect, vi } from 'vitest'

export type IoKind = 'fs' | 'rpc' | 'sql'
export type IoCounts = Record<IoKind, number>

const FS_BASE = ['readdir', 'opendir', 'stat', 'lstat', 'readFile', 'open', 'readlink'] as const
const FS_SYNC = [
  ...FS_BASE.map((m) => `${m}Sync`),
  'existsSync',
  'realpathSync',
  'accessSync',
  'createReadStream',
  'globSync',
  ...FS_BASE
]
const FS_PROMISES = [...FS_BASE, 'realpath', 'access', 'glob']
const totals: IoCounts = { fs: 0, rpc: 0, sql: 0 }
let active = false

function isRecursiveReaddir(method: string, args: readonly unknown[]): boolean {
  if (method !== 'readdir' && method !== 'readdirSync') {
    return false
  }
  const opt = args[1]
  return typeof opt === 'object' && opt !== null && 'recursive' in opt && Boolean(opt.recursive)
}

export function wrapIo<T extends (...args: never[]) => unknown>(kind: IoKind, fn: T): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wrapper preserves callable signature.
  return function (this: unknown, ...args: Parameters<T>) {
    totals[kind] += 1
    return fn.apply(this, args)
  } as T
}

export function countIo() {
  if (active) {
    throw new Error('countIo() is already active; call restore() before starting another counter.')
  }
  active = true
  const spies: { mockRestore: () => void }[] = []
  const inFlight = new Set<Promise<unknown>>()
  const spy = <T extends object>(kind: IoKind, target: T, ...methods: readonly string[]) => {
    for (const method of methods) {
      const orig: unknown = Reflect.get(target, method)
      if (typeof orig !== 'function' || vi.isMockFunction(orig)) {
        continue
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime typeof verified orig is a function.
      const fn = orig as (...args: never[]) => unknown
      const wrapped = function (this: unknown, ...args: never[]) {
        totals[kind] += 1
        const out = fn.apply(this, args)
        if (out instanceof Promise) {
          inFlight.add(out)
          const done = () => inFlight.delete(out)
          out.then(done, done)
        }
        if (kind === 'fs' && isRecursiveReaddir(method, args)) {
          if (Array.isArray(out) && out.length > 1) {
            totals.fs += out.length - 1
          } else if (out instanceof Promise) {
            return out.then((entries: unknown) => {
              if (Array.isArray(entries) && entries.length > 1) {
                totals.fs += entries.length - 1
              }
              return entries
            })
          }
        }
        return out
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spyOn binds a verified function property on target.
      const host = target as Record<string, (...a: never[]) => unknown>
      spies.push(vi.spyOn(host, method).mockImplementation(wrapped))
    }
  }
  spy('fs', fs, ...FS_SYNC)
  if (typeof fs.realpathSync.native === 'function') {
    spy('fs', fs.realpathSync, 'native')
  }
  spy('fs', files, ...FS_PROMISES)
  syncBuiltinESMExports()
  return {
    read: (): IoCounts => ({ ...totals }),
    delta: (b: IoCounts): IoCounts => ({
      fs: totals.fs - b.fs,
      rpc: totals.rpc - b.rpc,
      sql: totals.sql - b.sql
    }),
    wrap: wrapIo,
    spy,
    /** Waits out spied calls in flight, any calls their answers start, and `alongside` work. */
    settled: async (alongside?: () => Promise<unknown>): Promise<void> => {
      let before: number
      do {
        before = totals.fs + totals.rpc + totals.sql
        await Promise.allSettled(inFlight)
        await alongside?.()
        await nextLoopTurn()
      } while (inFlight.size > 0 || totals.fs + totals.rpc + totals.sql !== before)
    },
    restore: () => {
      for (const s of spies.splice(0)) {
        s.mockRestore()
      }
      active = false
      syncBuiltinESMExports()
    }
  }
}

export async function expectIoAtScale<T>(
  seed: (size: number) => Promise<T> | T,
  act: (state: T, size: number) => Promise<void> | void,
  options: {
    n: number
    ceiling: IoCounts | ((size: number) => IoCounts)
    io: ReturnType<typeof countIo>
    cleanup?: (state: T) => Promise<void> | void
  }
): Promise<void> {
  for (const size of [options.n, options.n * 10]) {
    const state = await seed(size)
    try {
      const before = options.io.read()
      await act(state, size)
      const ceiling =
        typeof options.ceiling === 'function' ? options.ceiling(size) : options.ceiling
      expect(options.io.delta(before), `at size ${size}`).toEqual(ceiling)
    } finally {
      await options.cleanup?.(state)
    }
  }
}
