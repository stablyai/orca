// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  createDomNavigationTracker,
  getComposedParentElement,
  KEYBOARD_NAV_POINTER_THRESHOLD_PX
} from './browser-dom-navigation'
import { BrowserPickerFrameDom } from './browser-picker-frame-dom'

afterEach(() => {
  document.body.replaceChildren()
})

describe('DOM hierarchy keyboard navigation tracker', () => {
  it('walks up to parent, remembers exact descended child on down, and navigates siblings', () => {
    const section = document.createElement('section')
    section.id = 'pricing'
    const first = document.createElement('button')
    first.id = 'first-btn'
    const second = document.createElement('button')
    second.id = 'second-btn'
    const icon = document.createElement('span')
    icon.id = 'second-icon'
    second.appendChild(icon)
    const third = document.createElement('button')
    third.id = 'third-btn'
    const script = document.createElement('script')
    section.append(first, second, script, third)
    document.body.appendChild(section)

    const tracker = createDomNavigationTracker()

    // Up from icon -> second button -> section -> stops before body.
    expect(tracker.step('up', icon, { x: 100, y: 100 })).toBe(second)
    expect(tracker.step('up', icon, { x: 100, y: 100 })).toBe(section)
    expect(tracker.step('up', icon, { x: 100, y: 100 })).toBe(section)

    // Down returns to exact remembered child (second, not first), then icon.
    expect(tracker.step('down', icon, { x: 100, y: 100 })).toBe(second)
    expect(tracker.step('down', icon, { x: 100, y: 100 })).toBe(icon)

    // Up to second, right skips <script> to third, left returns to second.
    expect(tracker.step('up', icon, { x: 100, y: 100 })).toBe(second)
    expect(tracker.step('right', icon, { x: 100, y: 100 })).toBe(third)
    expect(tracker.step('left', icon, { x: 100, y: 100 })).toBe(second)
    expect(tracker.step('left', icon, { x: 100, y: 100 })).toBe(first)
  })

  it('crosses open shadow DOM boundaries and ignores pointer jitter below threshold', () => {
    const host = document.createElement('div')
    host.id = 'shadow-host'
    const shadow = host.attachShadow({ mode: 'open' })
    const inner = document.createElement('button')
    inner.id = 'shadow-btn'
    shadow.appendChild(inner)
    document.body.appendChild(host)

    const tracker = createDomNavigationTracker()
    expect(tracker.step('up', inner, { x: 50, y: 50 })).toBe(host)
    expect(tracker.isActive()).toBe(true)

    // Jitter < threshold keeps keyboard navigation active.
    expect(tracker.notePointerMove(52, 53)).toBe(false)
    expect(tracker.isActive()).toBe(true)
    expect(tracker.step('down', inner, { x: 52, y: 53 })).toBe(inner)

    // Deliberate movement >= threshold exits keyboard navigation.
    expect(tracker.notePointerMove(50 + KEYBOARD_NAV_POINTER_THRESHOLD_PX, 50)).toBe(true)
    expect(tracker.isActive()).toBe(false)
    expect(tracker.current()).toBeNull()
  })

  it('ignores named form control shadowing and traverses cross-realm parents by nodeType', () => {
    const form = document.createElement('form')
    const shadowParentEl = document.createElement('input')
    shadowParentEl.name = 'parentElement'
    const shadowParentNode = document.createElement('input')
    shadowParentNode.name = 'parentNode'
    const shadowOwnerDoc = document.createElement('input')
    shadowOwnerDoc.name = 'ownerDocument'
    const button = document.createElement('button')
    form.append(shadowParentEl, shadowParentNode, shadowOwnerDoc, button)
    document.body.appendChild(form)

    expect(BrowserPickerFrameDom.ownerDocument(form)).toBe(document)
    expect(BrowserPickerFrameDom.parent(form)).toBe(document.body)
    expect(getComposedParentElement(form)).toBe(document.body)

    // Foreign-realm nodes fail instanceof Element / ShadowRoot against this realm.
    const foreignHost = document.createElement('div')
    const foreignShadow = foreignHost.attachShadow({ mode: 'open' })
    const foreignChild = document.createElement('button')
    foreignShadow.appendChild(foreignChild)
    const foreignWrap = document.createElement('div')
    const foreignInner = document.createElement('span')
    foreignWrap.appendChild(foreignInner)
    Object.setPrototypeOf(foreignShadow, { nodeType: 11, host: foreignHost })
    Object.setPrototypeOf(foreignWrap, { nodeType: 1 })
    expect(foreignWrap instanceof Element).toBe(false)
    expect(foreignShadow instanceof ShadowRoot).toBe(false)
    expect(getComposedParentElement(foreignChild)).toBe(foreignHost)
    expect(getComposedParentElement(foreignInner)).toBe(foreignWrap)
  })
})
