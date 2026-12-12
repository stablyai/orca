import { describe, expect, it } from 'vitest'
import { selectAutoAdvertisedPairingAddress } from './pairing-address-auto-selection'

describe('selectAutoAdvertisedPairingAddress', () => {
  it('skips container and cluster interfaces but keeps the tun0 VPN', () => {
    expect(
      selectAutoAdvertisedPairingAddress([
        { name: 'kube-bridge', address: '10.96.0.1' },
        { name: 'tunl0', address: '10.244.0.1' },
        { name: 'vxlan.calico', address: '10.244.1.0' },
        { name: 'podman0', address: '10.88.0.1' },
        { name: 'incusbr0', address: '10.12.0.1' },
        { name: 've-web', address: '192.168.77.1' },
        { name: 'tun0', address: '10.8.0.2' }
      ])
    ).toBe('10.8.0.2')
  })

  it('prefers a real adapter over an earlier tunnel adapter', () => {
    expect(
      selectAutoAdvertisedPairingAddress([
        { name: 'singbox_tun', address: '172.18.0.1', hasDefaultRoute: true, tunnel: true },
        { name: 'Wi-Fi', address: '192.168.0.103' }
      ])
    ).toBe('192.168.0.103')
  })

  it('keeps a Tailscale tailnet ahead of a real adapter', () => {
    expect(
      selectAutoAdvertisedPairingAddress([
        { name: 'Wi-Fi', address: '192.168.0.103' },
        { name: 'tailscale0', address: '100.96.0.2' }
      ])
    ).toBe('100.96.0.2')
  })

  it('does not let a Twingate CGNAT tunnel outrank a real adapter', () => {
    expect(
      selectAutoAdvertisedPairingAddress([
        { name: 'tun0', address: '100.96.0.2', tunnel: true },
        { name: 'Wi-Fi', address: '192.168.0.103' }
      ])
    ).toBe('192.168.0.103')
  })
})
