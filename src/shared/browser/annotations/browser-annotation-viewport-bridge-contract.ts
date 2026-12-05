import type { BrowserGrabRect } from '../element-grab/browser-grab-types'
import { isValidBrowserGrabRect } from './browser-annotation-viewport-report'

export type BrowserAnnotationViewportBridgeMarker = {
  id: string
  index: number
  label?: string
  kind?: 'annotation' | 'selection'
  rectPage: BrowserGrabRect
  rectViewport: BrowserGrabRect
  isFixed: boolean
}

export type BrowserSetAnnotationViewportBridgeArgs = {
  browserPageId: string
  enabled: boolean
  emitViewport: boolean
  markers: BrowserAnnotationViewportBridgeMarker[]
  selectionId?: string
  token: string
}

export type BrowserAnnotationViewportBridgeOptions = {
  enabled: boolean
  emitViewport: boolean
  markers: BrowserAnnotationViewportBridgeMarker[]
  selectionId?: string
  token: string
}

export const BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS = 200
export const BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID = 1207
export const BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX = '__orca_annotation_viewport__:'
// Set by the grab overlay on the element it froze on, so the isolated bridge can measure it.
export const BROWSER_GRAB_SELECTED_ATTRIBUTE = 'data-orca-grab-selected'
// Set by the grab overlay on the element a hover read (C/S) describes, so the preload can match it to its own hit.
export const BROWSER_GRAB_HOVER_ATTRIBUTE = 'data-orca-grab-hover'

export function isValidBrowserAnnotationViewportBridgeToken(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{16,80}$/.test(value)
}

export function isValidBrowserAnnotationViewportBridgeMarkers(
  value: unknown
): value is BrowserAnnotationViewportBridgeMarker[] {
  return (
    Array.isArray(value) &&
    value.length <= BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS &&
    value.every((marker) => {
      if (!marker || typeof marker !== 'object') {
        return false
      }
      const candidate = marker as Record<string, unknown>
      return (
        typeof candidate.id === 'string' &&
        candidate.id.length > 0 &&
        candidate.id.length <= 140 &&
        Number.isInteger(candidate.index) &&
        (candidate.index as number) >= 0 &&
        (candidate.index as number) < BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS &&
        (candidate.label === undefined ||
          (typeof candidate.label === 'string' &&
            candidate.label.length > 0 &&
            candidate.label.length <= 16)) &&
        (candidate.kind === undefined ||
          candidate.kind === 'annotation' ||
          candidate.kind === 'selection') &&
        typeof candidate.isFixed === 'boolean' &&
        isValidBrowserGrabRect(candidate.rectPage) &&
        isValidBrowserGrabRect(candidate.rectViewport)
      )
    })
  )
}

export const GRAB_SELECTED_ELEMENT_LOOKUP_SCRIPT = `  const findMarked = (root) =>
    Array.from(root.querySelectorAll('[' + selectedAttribute + ']')).filter(
      (candidate) => candidate.getAttribute(selectedAttribute) === selectionId
    );

  const findMarkedInDescendants = (root) => {
    const pending = [root];
    const found = [];
    while (pending.length > 0 && found.length < 2) {
      const scope = pending.pop();
      if (scope !== root) {
        found.push(...findMarked(scope).slice(0, 2));
      }
      for (const element of scope.querySelectorAll('*')) {
        const shadow = element.shadowRoot;
        const child = pickerFrameDom.childDocument(element);
        if (shadow?.nodeType === 11) pending.push(shadow);
        if (child) pending.push(child);
      }
    }
    return found;
  };

`
