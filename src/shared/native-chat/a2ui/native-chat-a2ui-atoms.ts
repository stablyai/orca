// Which a2ui fences carry the atoms vocabulary (a2uicatalog). The surface default stays the
// basic catalog; an atoms component either names a catalog of its own (`@catalogId`, the
// emitter's protocol — one of the 14 pack catalogs or the base document) or wears a snake_case
// name the basic catalog does not know. Either way the vendored renderer draws it and the
// native basic path would skip it, so the host routes those surfaces to the bundle's frame.

import { BASIC_COMPONENTS } from '@a2ui/web_core/v1_0'

import type { A2uiWireMessage } from './native-chat-a2ui-schemas'

export const A2UI_BASIC_CATALOG_ID =
  'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'

const BASIC_NAMES: ReadonlySet<string> = new Set(
  BASIC_COMPONENTS.map((component) => component.name)
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The wire's index signatures keep a property access at unknown; the component name and the
// catalog envelope key are the only two fields dispatch needs.
function catalogOf(component: Record<string, unknown>): string | undefined {
  for (const key of ['@catalogId', 'catalogId']) {
    const value = component[key]
    if (typeof value === 'string' && value !== '' && value !== A2UI_BASIC_CATALOG_ID) {
      return value
    }
  }
  return undefined
}

export function isA2uiExtensionComponent(component: unknown): boolean {
  if (!isRecord(component) || typeof component.component !== 'string') {
    return false
  }
  // Atoms are snake_case against the basic catalog's PascalCase; a name the basics do not know
  // is an atoms name even when the emitter forgot the envelope.
  if (!BASIC_NAMES.has(component.component)) {
    return true
  }
  // A basic-named component that names another catalog is an extension under a collision.
  return catalogOf(component) !== undefined
}

function componentsOf(message: A2uiWireMessage): readonly unknown[] {
  if ('createSurface' in message && isRecord(message.createSurface)) {
    const components = message.createSurface.components
    return Array.isArray(components) ? components : []
  }
  if ('updateComponents' in message && isRecord(message.updateComponents)) {
    const components = message.updateComponents.components
    return Array.isArray(components) ? components : []
  }
  return []
}

export function messageHasA2uiExtensionComponent(message: A2uiWireMessage): boolean {
  return componentsOf(message).some(isA2uiExtensionComponent)
}

/** Every surface this fence's creates or updates name with at least one atoms component: a
 *  create can start with basics and an updateComponents can add atoms later in the same fence. */
export function a2uiExtensionSurfaceIds(messages: readonly A2uiWireMessage[]): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    const operation =
      'createSurface' in message
        ? message.createSurface
        : 'updateComponents' in message
          ? message.updateComponents
          : undefined
    if (!isRecord(operation)) {
      continue
    }
    const { surfaceId, components } = operation
    if (
      typeof surfaceId === 'string' &&
      Array.isArray(components) &&
      components.some(isA2uiExtensionComponent)
    ) {
      ids.add(surfaceId)
    }
  }
  return ids
}
