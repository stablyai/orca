import { expect, it } from 'vitest'
import { checkoutPlan, readCheckoutRows, explorerStatusEntries } from './explorer-checkout-status'
import { buildFolderStatusMap, buildStatusMap } from './git-path-decoration'

const directory = (path: string) => ({ path: `${path}/`, status: 'untracked' as const })
const marker = (path: string) => ({ path, marker: true })
const gitlink = (path: string) => ({
  path,
  status: 'modified' as const,
  submodule: { commitChanged: true, trackedChanges: false, untrackedChanges: false }
})

it('shares both checkout budgets and four workers across discovery levels', async () => {
  const plan = checkoutPlan(
    [directory('open'), directory('closed')],
    [
      marker('open'),
      ...Array.from({ length: 40 }, (_, i) => ({ path: `open/${i}`, marker: false, paged: true }))
    ]
  )
  if (!plan) {
    throw new Error('missing plan')
  }
  let active = 0
  let peak = 0
  const calls: string[] = []
  await readCheckoutRows(plan, async (path) => {
    calls.push(path)
    active++
    peak = Math.max(peak, active)
    await Promise.resolve()
    active--
    return path === 'open'
      ? Array.from({ length: 40 }, (_, i) => [gitlink(String(i)), directory(`other${i}`)]).flat()
      : []
  })
  expect(calls).toHaveLength(42)
  expect(new Set(calls).size).toBe(42)
  expect(calls).toContain('open/30')
  expect(calls).not.toContain('open/31')
  expect(calls).toContain('open/other8')
  expect(calls).not.toContain('open/other9')
  expect(peak).toBe(4)
})

it('keeps gitlinks but only the deepest checkout owns a file', async () => {
  const root = [directory('lib/clean'), gitlink('module'), directory('old')]
  const plan = checkoutPlan(root, [{ path: 'module', marker: false }, marker('module/inner')])
  if (!plan) {
    throw new Error('missing plan')
  }
  const rows = await readCheckoutRows(plan, async (path) => {
    if (path === 'old') {
      throw new Error('child unavailable')
    }
    if (path === 'module') {
      return [gitlink('inner'), { path: 'inner/clean', status: 'modified' }]
    }
    if (path === 'module/inner') {
      return [{ path: 'src/edit', status: 'added' }]
    }
    return []
  })
  const entries = explorerStatusEntries(root, rows ?? [])
  expect([...buildFolderStatusMap(entries)]).toEqual([
    ['module', 'modified'],
    ['module/inner', 'modified'],
    ['module/inner/src', 'added']
  ])
  expect(buildStatusMap(entries).get('module/inner/src/edit')).toBe('added')
  expect(buildStatusMap(entries).has('module/inner/clean')).toBe(false)
})
