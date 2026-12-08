import { describe, expect, it } from 'vitest'
import {
  wslHostConnectByHandMessage,
  wslHostStoppedMessage,
  withoutWslHostRefusalLines
} from './wsl-host-stopped-message'

describe('withoutWslHostRefusalLines', () => {
  it('clears the Connect-wait and stop refusals of this distro only', () => {
    const error = [
      `Error invoking remote method: Error: ${wslHostConnectByHandMessage('Ubuntu')}`,
      wslHostStoppedMessage('Ubuntu'),
      wslHostConnectByHandMessage('Debian')
    ].join('\n')
    expect(withoutWslHostRefusalLines(error, 'Ubuntu')).toBe(wslHostConnectByHandMessage('Debian'))
    expect(withoutWslHostRefusalLines(wslHostConnectByHandMessage('Ubuntu'), 'Ubuntu')).toBeNull()
  })
})
