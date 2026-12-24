import { expect, it, vi } from 'vitest'
import { RelayLinkLanesClient } from './relay-link-lanes-client'

it('every lane hears that its link closed, though one of them fails on hearing it', () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const lanes = new RelayLinkLanesClient(
    () => true,
    () => 0
  )
  const heard: string[] = []
  const open = (name: string, fails = false) =>
    lanes.open({
      onMessage: () => {},
      onClose: (code, reason) => {
        heard.push(`${name} ${code} ${reason}`)
        if (fails) {
          throw new Error('listener failed')
        }
      }
    })
  open('first', true)
  open('second')
  lanes.closeAll(1006, 'gone')
  expect(heard).toEqual(['first 1006 gone', 'second 1006 gone'])
  expect(logged).toHaveBeenCalledOnce()
  logged.mockRestore()
})
