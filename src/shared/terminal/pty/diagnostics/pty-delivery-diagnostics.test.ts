import { expect, it } from 'vitest'
import { createPtyDeliveryBreadcrumbRing } from './pty-delivery-diagnostics'

it('retains one gate slot and reports a lower bound after 32 distinct PTYs', () => {
  const ring = createPtyDeliveryBreadcrumbRing(2, Number.POSITIVE_INFINITY)
  ring.record('power-resume')
  for (let id = 1; id <= 32; id++) {
    ring.recordGate('gate-mark', `/workspace@@${id}`)
  }
  ring.recordGate('gate-mark', '/workspace@@1')
  expect(ring.snapshot().at(-1)?.detail).toEqual({ id: '…@@1', distinctPtyCount: 32 })

  for (let id = 33; id <= 100; id++) {
    ring.recordGate('gate-mark', `/workspace@@${id}`)
  }
  expect(ring.snapshot()).toMatchObject([
    { kind: 'power-resume' },
    { kind: 'gate-mark', repeats: 101, detail: { id: '…@@100', distinctPtyCount: '32+' } }
  ])

  ring.recordGate('gate-unmark', '/workspace@@1')
  expect(ring.snapshot().at(-1)?.detail).toEqual({ id: '…@@1', distinctPtyCount: 1 })
})
