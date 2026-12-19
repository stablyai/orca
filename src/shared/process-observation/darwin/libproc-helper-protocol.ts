import type { LibprocProcessRow, LibprocQuery } from './libproc-native-loader'

export type LibprocHelperRequest =
  | { id: number; method: 'readProcessTable'; query: LibprocQuery }
  | { id: number; method: 'readProcessCwd'; pid: number }
  | { id: number; method: 'readProcessPath'; pid: number }

export type LibprocHelperValue = LibprocProcessRow[] | string | null

export type LibprocHelperResponse =
  | { id: number; ok: true; value: LibprocHelperValue }
  | { id: number; ok: false; error: { message: string } }
