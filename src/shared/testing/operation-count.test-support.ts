import fs from 'node:fs'
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { expect, vi } from 'vitest'

export type IoKind = 'fs' | 'rpc' | 'sql'
export type IoCounts = Record<IoKind, number>

const FS_BASE = ['readdir', 'opendir', 'stat', 'lstat', 'readFile', 'open'] as const
const FS_SYNC = [...FS_BASE.map((m) => `${m}Sync`), 'existsSync', ...FS_BASE]
const FS_PROMISES = [...FS_BASE, 'realpath', 'access']
const totals: IoCounts = { fs: 0, rpc: 0, sql: 0 }

export function wrapIo<T extends (...args: never[]) => unknown>(kind: IoKind, fn: T): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wrapper preserves callable signature.
  return function (this: unknown, ...args: Parameters<T>) {
    totals[kind] += 1
    return fn.apply(this, args)
  } as T
}

export function countIo() {
  const spies: { mockRestore: () => void }[] = []
  const spy = <T extends object>(kind: IoKind, target: T, ...methods: readonly string[]) => {
    const obj = target
    for (const method of methods) {
      const orig: unknown = Reflect.get(obj, method)
      if (typeof orig !== 'function') {
        continue
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime typeof verified orig is a function.
      const wrapped = wrapIo(kind, orig as (...args: never[]) => unknown)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spyOn binds a verified function property on target.
      spies.push(
        vi
          .spyOn(obj as Record<string, (...a: never[]) => unknown>, method)
          .mockImplementation(wrapped)
      )
    }
  }
  spy('fs', fs, ...FS_SYNC)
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
    restore: () => {
      for (const s of spies.splice(0)) {
        s.mockRestore()
      }
      syncBuiltinESMExports()
    }
  }
}

export async function expectIoAtScale<T>(
  seed: (size: number) => Promise<T> | T,
  act: (state: T, size: number) => Promise<void> | void,
  options: {
    n: number
    ceiling: IoCounts
    io?: ReturnType<typeof countIo>
    cleanup?: (state: T) => Promise<void> | void
  }
): Promise<void> {
  const owned = options.io ? null : countIo()
  const io = options.io ?? owned!
  try {
    for (const size of [options.n, options.n * 10]) {
      const state = await seed(size)
      try {
        const before = io.read()
        await act(state, size)
        expect(io.delta(before)).toEqual(options.ceiling)
      } finally {
        await options.cleanup?.(state)
      }
    }
  } finally {
    owned?.restore()
  }
}
