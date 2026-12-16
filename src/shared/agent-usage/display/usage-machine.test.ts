import { expect, it } from 'vitest'
import { usageAreaSurface } from './usage-machine'

it('keeps the usage menu while a machine is picked, even with nothing to show', () => {
  for (const pickedMachine of ['local', 'runtime:build-box'] as const) {
    for (const empty of [true, false]) {
      expect(usageAreaSurface({ pickedMachine, empty, hasMeters: false })).toBe('menu')
    }
  }
  expect(usageAreaSurface({ pickedMachine: null, empty: true, hasMeters: false })).toBe('empty')
  expect(usageAreaSurface({ pickedMachine: null, empty: false, hasMeters: false })).toBe('none')
  expect(usageAreaSurface({ pickedMachine: null, empty: false, hasMeters: true })).toBe('menu')
})
