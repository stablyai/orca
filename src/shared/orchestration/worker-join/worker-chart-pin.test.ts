import { describe, expect, it } from 'vitest'
import { pinWorkerChart, pinnedChartRef } from './worker-chart-pin'

describe('pinWorkerChart', () => {
  it('keeps the one version the ref names, so helm never sees a tag next to another --version', () => {
    const pinned = pinWorkerChart(
      'oci://registry.example.com:5000/charts/orca-worker-pool:1.4.2_rel.7',
      '1.4.3'
    )
    expect(pinned).toEqual({
      ref: 'oci://registry.example.com:5000/charts/orca-worker-pool',
      version: '1.4.2+rel.7'
    })
    expect(pinned && pinnedChartRef(pinned)).toBe(
      'oci://registry.example.com:5000/charts/orca-worker-pool:1.4.2_rel.7'
    )
    expect(
      pinWorkerChart('oci://registry.example.com:5000/charts/orca-worker-pool', null)
    ).toBeNull()
  })
})
