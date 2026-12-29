import { expect, it } from 'vitest'
import { classifyTerminalOscLinkTarget } from './terminal-osc-link-target'

it.each([
  ['slack://channel?team=T1&id=C1', { kind: 'external-app', url: 'slack://channel?team=T1&id=C1' }],
  // A scheme alone also reads a path with a line number, so it is not another app's link.
  ['README.md:5', null],
  ['mailto:a@example.com', null],
  // Main refuses browser-internal schemes, so the hover hint must not offer them.
  ['chrome://settings', null]
])('reads OSC hyperlink target %s as an app link only when it is scheme://', (target, expected) => {
  const osc = classifyTerminalOscLinkTarget(target, {
    windowsPathsFirst: false,
    allowUncHost: false
  })
  expect(osc).toEqual(expected)
})
