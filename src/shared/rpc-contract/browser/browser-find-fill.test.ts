import { describe, expect, it } from 'vitest'
import { Find } from './browser-interaction-params'

describe('browser.find params', () => {
  it('keeps an empty fill string', () => {
    expect(
      Find.parse({
        locator: 'css',
        value: 'input',
        action: 'fill',
        text: ''
      })
    ).toEqual({
      locator: 'css',
      value: 'input',
      action: 'fill',
      text: ''
    })
  })
})
