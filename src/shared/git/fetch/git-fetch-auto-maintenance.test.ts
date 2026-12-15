import { describe, expect, it } from 'vitest'
import {
  GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS,
  withFetchSkipAutoMaintenanceArgs
} from './git-fetch-auto-maintenance'

describe('withFetchSkipAutoMaintenanceArgs', () => {
  it('prepends auto-maintenance suppression for fetch-like commands', () => {
    expect(withFetchSkipAutoMaintenanceArgs(['fetch', 'origin'])).toEqual([
      ...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS,
      'fetch',
      'origin'
    ])
    expect(withFetchSkipAutoMaintenanceArgs(['-C', '/repo', 'pull', '--rebase'])).toEqual([
      ...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS,
      '-C',
      '/repo',
      'pull',
      '--rebase'
    ])
    expect(withFetchSkipAutoMaintenanceArgs(['remote', 'update', 'origin'])).toEqual([
      ...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS,
      'remote',
      'update',
      'origin'
    ])
    expect(withFetchSkipAutoMaintenanceArgs(['submodule', 'update', '--init'])).toEqual([
      ...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS,
      'submodule',
      'update',
      '--init'
    ])
  })

  it('leaves non-fetch commands and explicitly configured fetches unchanged', () => {
    for (const unchanged of [
      ['status', '--porcelain=v2'],
      ['remote', '-v'],
      ['submodule', 'status'],
      [...GIT_FETCH_SKIP_AUTO_MAINTENANCE_CONFIG_ARGS, 'fetch', 'origin'],
      ['-c', 'gc.auto=1', 'fetch', 'origin']
    ]) {
      expect(withFetchSkipAutoMaintenanceArgs(unchanged)).toBe(unchanged)
    }
  })
})
