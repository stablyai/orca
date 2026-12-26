import { describe, expect, it } from 'vitest'
import { whereMapsFolder } from './perforce-client-view'

// Shape of real `p4 -ztag where <dir>\...` output (P4D 2026.1): `unmap` precedes its own record.
const record = (depot: string, unmap = false): string =>
  `${unmap ? '... unmap \n' : ''}... depotFile //depot/${depot}\n... clientFile //ws/${depot}\n... path D:/ws/${depot}\n\n`

describe('whereMapsFolder', () => {
  it('maps a folder only when some view line includes it', () => {
    expect(whereMapsFolder(record('game/...') + record('game/.idea/...', true))).toBe(true)
    expect(whereMapsFolder(record('game/Temp/...', true) + record('game/Logs/...', true))).toBe(
      false
    )
    expect(whereMapsFolder('')).toBe(false)
  })
})
