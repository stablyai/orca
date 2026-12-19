import { describe, expect, it } from 'vitest'
import { parseTailscaleStatus } from './tailscale-status'

const status = {
  BackendState: 'Running',
  CurrentTailnet: { MagicDNSEnabled: true },
  Peer: {
    a: {
      HostName: 'localhost',
      DNSName: 'phone.tail1.ts.net.',
      OS: 'iOS',
      Online: false,
      TailscaleIPs: ['100.64.0.2']
    },
    b: {
      HostName: 'Build Box',
      DNSName: 'build-box.tail1.ts.net.',
      OS: 'linux',
      Online: true,
      TailscaleIPs: ['fd7a::1', '100.64.0.1']
    },
    c: { HostName: 'exit', Tags: ['tag:mullvad-exit-node'], TailscaleIPs: ['100.64.0.3'] }
  }
}

describe('parseTailscaleStatus', () => {
  it('turns status JSON into dialable SSH peers, online first', () => {
    expect(parseTailscaleStatus(JSON.stringify(status))).toEqual([
      {
        hostname: 'build-box',
        address: 'build-box.tail1.ts.net',
        ip: '100.64.0.1',
        os: 'linux',
        online: true
      },
      {
        hostname: 'phone',
        address: 'phone.tail1.ts.net',
        ip: '100.64.0.2',
        os: 'iOS',
        online: false
      }
    ])
    expect(parseTailscaleStatus(JSON.stringify({ ...status, BackendState: 'Stopped' }))).toEqual([])
    expect(parseTailscaleStatus('not json')).toEqual([])
  })
})
