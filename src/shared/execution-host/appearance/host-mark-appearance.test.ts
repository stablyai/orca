import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId, toSshExecutionHostId } from '../execution-host'
import { resolveHostMarkAppearances, type HostMarkInput } from './host-mark-appearance'

const runtime = (id: string, order: number, label = id): HostMarkInput => ({
  id: toRuntimeExecutionHostId(id),
  label,
  group: 'runtime',
  order
})
const ssh = (id: string, order: number): HostMarkInput => ({
  id: toSshExecutionHostId(id),
  label: id,
  group: 'ssh',
  order
})

describe('resolveHostMarkAppearances', () => {
  it('gives every host a distinct auto color while the palette has room', () => {
    const hosts = [runtime('a', 1), runtime('b', 2), ssh('c', 1), ssh('d', 2)]
    const colors = [...resolveHostMarkAppearances(hosts, {}).values()].map((mark) => mark.color)
    expect(new Set(colors).size).toBe(hosts.length)
  })

  it('keeps a picked color and never moves an existing host when one is added', () => {
    const before = resolveHostMarkAppearances([runtime('a', 1), ssh('c', 1)], {})
    const after = resolveHostMarkAppearances([runtime('a', 1), runtime('b', 2), ssh('c', 1)], {
      [toSshExecutionHostId('c')]: { markColor: '#8b5cf6' }
    })
    expect(after.get(toSshExecutionHostId('c'))?.color).toBe('#8b5cf6')
    expect(after.get(toRuntimeExecutionHostId('a'))?.color).toBe(
      before.get(toRuntimeExecutionHostId('a'))?.color
    )
  })

  it('keeps a peer on its auto hue when another host picks a color', () => {
    const hosts = [runtime('a', 1, 'build-box'), runtime('b', 2, 'nightly')]
    const auto = resolveHostMarkAppearances(hosts, {})
    const picked = resolveHostMarkAppearances(hosts, {
      [toRuntimeExecutionHostId('a')]: { markColor: '#8b5cf6' }
    })
    expect(picked.get(toRuntimeExecutionHostId('a'))?.color).toBe('#8b5cf6')
    expect(picked.get(toRuntimeExecutionHostId('b'))?.color).toBe(
      auto.get(toRuntimeExecutionHostId('b'))?.color
    )
  })

  it('treats the neutral palette color as auto and keeps monograms distinct', () => {
    const marks = resolveHostMarkAppearances(
      [runtime('a', 1, 'build-box'), runtime('b', 2, 'build-box-2')],
      { [toRuntimeExecutionHostId('a')]: { markColor: '#737373' } }
    )
    expect(marks.get(toRuntimeExecutionHostId('a'))?.color).not.toBe('#737373')
    expect(marks.get(toRuntimeExecutionHostId('a'))?.monogram).toBe('B')
    expect(marks.get(toRuntimeExecutionHostId('b'))?.monogram).not.toBe('B')
  })

  it('uses a typed monogram over the derived one', () => {
    const marks = resolveHostMarkAppearances([runtime('a', 1, 'build-box')], {
      [toRuntimeExecutionHostId('a')]: { monogram: 'x' }
    })
    expect(marks.get(toRuntimeExecutionHostId('a'))?.monogram).toBe('X')
  })
})
