export type BrowserDomNavDirection = 'up' | 'down' | 'left' | 'right'

/** Pointer movement below this distance (CSS px) does not cancel keyboard DOM navigation. */
export const KEYBOARD_NAV_POINTER_THRESHOLD_PX = 6

const NON_SELECTABLE_TAGS = new Set([
  'HTML',
  'BODY',
  'HEAD',
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'LINK',
  'META'
])

const MAX_DESCENT_HISTORY = 64

export function isBrowserDomNavDirection(value: unknown): value is BrowserDomNavDirection {
  return value === 'up' || value === 'down' || value === 'left' || value === 'right'
}

export function isSelectableDomElement(element: Element | null | undefined): element is Element {
  if (!element || !element.isConnected) {
    return false
  }
  if (NON_SELECTABLE_TAGS.has(element.tagName.toUpperCase())) {
    return false
  }
  if (
    element.id === '__orca-grab-host' ||
    element.hasAttribute('data-orca-browser-annotation-overlay')
  ) {
    return false
  }
  return true
}

// Why: a framed node belongs to another realm, where instanceof checks fail.
const isShadowRootNode = (node: Node | null): node is ShadowRoot =>
  node?.nodeType === Node.DOCUMENT_FRAGMENT_NODE
const isElementNode = (node: Node | null): node is Element => node?.nodeType === Node.ELEMENT_NODE

export function getComposedParentElement(element: Element): Element | null {
  const slot = element.assignedSlot
  if (slot && slot.localName === 'slot') {
    return slot
  }
  const parent = element.parentNode
  if (isShadowRootNode(parent)) {
    return parent.host ?? null
  }
  return isElementNode(parent) ? parent : null
}

function hasVisibleBox(element: Element): boolean {
  try {
    const rect = element.getBoundingClientRect()
    return rect.width > 0 || rect.height > 0
  } catch {
    return false
  }
}

function findFirstSelectableChild(element: Element): Element | null {
  const roots: HTMLCollection[] = []
  try {
    if (element.shadowRoot && element.shadowRoot.children.length > 0) {
      roots.push(element.shadowRoot.children)
    }
  } catch {
    // Page code may shadow shadowRoot; fall back to light children.
  }
  roots.push(element.children)

  let fallback: Element | null = null
  for (const collection of roots) {
    for (let index = 0; index < collection.length; index += 1) {
      const child = collection[index]
      if (!isSelectableDomElement(child)) {
        continue
      }
      if (!fallback) {
        fallback = child
      }
      if (hasVisibleBox(child)) {
        return child
      }
    }
  }
  return fallback
}

function findSelectableSibling(element: Element, direction: 'left' | 'right'): Element | null {
  let cursor = direction === 'left' ? element.previousElementSibling : element.nextElementSibling
  let fallback: Element | null = null
  while (cursor) {
    if (isSelectableDomElement(cursor)) {
      if (!fallback) {
        fallback = cursor
      }
      if (hasVisibleBox(cursor)) {
        return cursor
      }
    }
    cursor = direction === 'left' ? cursor.previousElementSibling : cursor.nextElementSibling
  }
  return fallback
}

export type DomNavigationTracker = {
  isActive: () => boolean
  current: () => Element | null
  anchorPointer: (point: { x: number; y: number } | null) => void
  /** Returns true when pointer movement is deliberate and resets keyboard navigation. */
  notePointerMove: (x: number, y: number) => boolean
  step: (
    direction: BrowserDomNavDirection,
    seed: Element | null,
    pointer: { x: number; y: number } | null
  ) => Element | null
  reset: () => void
}

export function createDomNavigationTracker(): DomNavigationTracker {
  let active = false
  let currentEl: Element | null = null
  let anchor: { x: number; y: number } | null = null
  const descentHistory: Element[] = []

  const reset = (): void => {
    active = false
    currentEl = null
    anchor = null
    descentHistory.length = 0
  }

  return {
    isActive: () => active && currentEl !== null && currentEl.isConnected,
    current: () => (currentEl && currentEl.isConnected ? currentEl : null),
    anchorPointer: (point) => {
      anchor = point ? { x: point.x, y: point.y } : null
    },
    notePointerMove: (x, y) => {
      if (!active) {
        return true
      }
      if (anchor) {
        const dx = x - anchor.x
        const dy = y - anchor.y
        if (
          dx * dx + dy * dy <
          KEYBOARD_NAV_POINTER_THRESHOLD_PX * KEYBOARD_NAV_POINTER_THRESHOLD_PX
        ) {
          return false
        }
      }
      reset()
      return true
    },
    step: (direction, seed, pointer) => {
      const base =
        active && currentEl && currentEl.isConnected
          ? currentEl
          : isSelectableDomElement(seed)
            ? seed
            : null
      if (!base) {
        return null
      }
      let next: Element | null = null
      if (direction === 'up') {
        let parent = getComposedParentElement(base)
        while (parent && !isSelectableDomElement(parent)) {
          if (parent === document.body || parent === document.documentElement) {
            parent = null
            break
          }
          parent = getComposedParentElement(parent)
        }
        if (parent) {
          if (descentHistory.length >= MAX_DESCENT_HISTORY) {
            descentHistory.shift()
          }
          descentHistory.push(base)
          next = parent
        }
      } else if (direction === 'down') {
        while (descentHistory.length > 0) {
          const remembered = descentHistory.pop()!
          if (isSelectableDomElement(remembered) && getComposedParentElement(remembered) === base) {
            next = remembered
            break
          }
        }
        if (!next) {
          next = findFirstSelectableChild(base)
        }
      } else {
        next = findSelectableSibling(base, direction)
        if (next) {
          descentHistory.length = 0
        }
      }

      if (!active && pointer) {
        anchor = { x: pointer.x, y: pointer.y }
      }
      active = true
      currentEl = next ?? base
      return currentEl
    },
    reset
  }
}
