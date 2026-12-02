import { describe, expect, it } from 'vitest'
import { parseOpenShellGatewayList, parseOpenShellStatus } from './openshell-cli-output'

// Captured from OpenShell 0.1.9. The gateway read here is the one cleanup later targets, so a
// misread would leave a sandbox running on another gateway after its workspace is deleted.
describe('OpenShell CLI output', () => {
  it('reads the active gateway and its connection state from `openshell status`', () => {
    const text = `Server Status

  Gateway: openshell
  Server: https://127.0.0.1:17670
  Status: Connected
  Authentication: Authenticated (mTLS transport)
  Version: 0.1.9
`
    expect(parseOpenShellStatus(text)).toEqual({
      gateway: 'openshell',
      server: 'https://127.0.0.1:17670',
      connected: true,
      version: '0.1.9'
    })
    expect(parseOpenShellStatus(text.replace('Connected', 'Disconnected'))?.connected).toBe(false)
    expect(parseOpenShellStatus('Error: no gateway')).toBeNull()
  })

  it('lists gateways and marks the active one', () => {
    const text = `  NAME       ENDPOINT                    TYPE    SOURCE  AUTH
* openshell  https://127.0.0.1:17670     local   user    mtls
  k8s-prod   https://gw.example.com:443  remote  user    oidc
`
    expect(parseOpenShellGatewayList(text)).toEqual([
      { name: 'openshell', endpoint: 'https://127.0.0.1:17670', active: true },
      { name: 'k8s-prod', endpoint: 'https://gw.example.com:443', active: false }
    ])
  })
})
