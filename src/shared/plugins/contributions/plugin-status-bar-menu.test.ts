import { describe, expect, it } from 'vitest'
import { pluginStatusBarItemPatchSchema } from './plugin-status-bar-item-contribution'

const parse = (patch: object) => pluginStatusBarItemPatchSchema.safeParse(patch)

describe('statusBar.update menu', () => {
  it('accepts rows, notes and separators, and strips unsafe text', () => {
    const result = parse({
      menuTitle: 'Decisions',
      menu: [
        { id: 'open', label: 'Open\u202Einbox', detail: '3 pending', command: 'decisions.open' },
        { separator: true },
        { id: 'offline', label: 'Bot offline', tone: 'warning' }
      ]
    })
    expect(result.success).toBe(true)
    expect(result.data?.menu?.[0]).toMatchObject({ label: 'Openinbox' })
  })

  it('refuses markup-free escapes: unknown keys, duplicate ids, empty labels and oversize menus', () => {
    expect(parse({ menu: [{ id: 'a', label: 'A', html: '<b>x</b>' }] }).success).toBe(false)
    expect(parse({ menu: [{ separator: true, label: 'A' }] }).success).toBe(false)
    expect(parse({ menu: [{ id: 'a', label: '' }] }).success).toBe(false)
    expect(
      parse({
        menu: [
          { id: 'a', label: 'A' },
          { id: 'a', label: 'B' }
        ]
      }).success
    ).toBe(false)
    const many = Array.from({ length: 17 }, (_, index) => ({ id: `r${index}`, label: 'Row' }))
    expect(parse({ menu: many }).success).toBe(false)
    expect(parse({ menu: many.slice(0, 16) }).success).toBe(true)
    expect(parse({ menu: [] }).success).toBe(true)
  })
})
