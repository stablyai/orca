// Surfaces built from a chat's blocks in order: a later block's updates change an earlier card, and
// the person's own edits (saved per surface on the host) sit on top of the agent's data.

import {
  ORCA_UI_CATALOG_ID,
  ORCA_UI_UNSUPPORTED_COMPONENTS,
  isOrcaUiCatalogId,
  orcaUiChildIds,
  orcaUiMessageSurfaceId,
  type OrcaUiComponent,
  type OrcaUiMessage
} from './orca-ui-catalog'
import type { OrcaUiIssue } from './orca-ui-block'
import {
  isOrcaUiObject,
  orcaUiPointerSegments,
  orcaUiSetAt,
  type OrcaUiJson,
  type OrcaUiObject
} from './orca-ui-data-model'

export type OrcaUiComponentOrigin = { messageIndex: number; path: string }

export type OrcaUiSurface = {
  surfaceId: string
  catalogId: string
  components: ReadonlyMap<string, OrcaUiComponent>
  origins: ReadonlyMap<string, OrcaUiComponentOrigin>
  dataModel: OrcaUiObject
  /** How many agent messages built this surface; a saved edit names the count it was made on. */
  revision: number
  deleted: boolean
}

/** The person's edits to a surface's data, made when the agent's messages had reached `base`. */
export type OrcaUiSavedState = { base: number; dataModel: OrcaUiObject }

export type OrcaUiSurfaces = Map<string, OrcaUiSurface>

function withComponents(
  surface: OrcaUiSurface,
  components: readonly OrcaUiComponent[],
  messageIndex: number,
  listPath: string
): OrcaUiSurface {
  const next = new Map(surface.components)
  const origins = new Map(surface.origins)
  components.forEach((component, index) => {
    next.set(component.id, component)
    origins.set(component.id, { messageIndex, path: `${listPath}/${index}` })
  })
  return { ...surface, components: next, origins }
}

/**
 * Applies one block's messages. Problems the spec names (an update before its createSurface, a
 * second createSurface for a live id) become issues; the rest of the block still applies.
 */
export function applyOrcaUiMessages(
  surfaces: OrcaUiSurfaces,
  messages: readonly OrcaUiMessage[],
  saved: ReadonlyMap<string, OrcaUiSavedState> = new Map()
): OrcaUiIssue[] {
  const issues: OrcaUiIssue[] = []
  messages.forEach((message, messageIndex) => {
    const fail = (surfaceId: string, text: string, path = '/'): void => {
      issues.push({ code: 'VALIDATION_FAILED', surfaceId, path, message: text, messageIndex })
    }
    if ('createSurface' in message) {
      const body = message.createSurface
      const existing = surfaces.get(body.surfaceId)
      if (existing && !existing.deleted) {
        fail(
          body.surfaceId,
          `Surface "${body.surfaceId}" already exists; change it with updateComponents or updateDataModel, or deleteSurface first`,
          '/createSurface/surfaceId'
        )
        return
      }
      const catalogId = body.catalogId ?? ORCA_UI_CATALOG_ID
      if (!isOrcaUiCatalogId(catalogId)) {
        fail(
          body.surfaceId,
          `Unknown catalog "${catalogId}"; use ${ORCA_UI_CATALOG_ID}`,
          '/createSurface/catalogId'
        )
        return
      }
      const created: OrcaUiSurface = {
        surfaceId: body.surfaceId,
        catalogId,
        components: new Map(),
        origins: new Map(),
        dataModel: (body.dataModel ?? {}) as OrcaUiObject,
        revision: (existing?.revision ?? 0) + 1,
        deleted: false
      }
      surfaces.set(
        body.surfaceId,
        restore(
          withComponents(created, body.components ?? [], messageIndex, '/createSurface/components'),
          saved
        )
      )
      return
    }
    const surfaceId = orcaUiMessageSurfaceId(message)
    const surface = surfaces.get(surfaceId)
    if (!surface || surface.deleted) {
      fail(
        surfaceId,
        `Surface "${surfaceId}" doesn't exist; send createSurface first`,
        `/${Object.keys(message).find((k) => k !== 'version')}/surfaceId`
      )
      return
    }
    let next: OrcaUiSurface
    if ('updateComponents' in message) {
      next = withComponents(
        surface,
        message.updateComponents.components,
        messageIndex,
        '/updateComponents/components'
      )
    } else if ('updateDataModel' in message) {
      const { path = '/', value } = message.updateDataModel
      const segments = orcaUiPointerSegments(path)
      if (!segments) {
        fail(surfaceId, `"${path}" isn't a JSON Pointer`, '/updateDataModel/path')
        return
      }
      const written = orcaUiSetAt(
        surface.dataModel,
        segments,
        value === null ? undefined : (value as OrcaUiJson)
      )
      next = { ...surface, dataModel: isOrcaUiObject(written) ? written : {} }
    } else {
      next = { ...surface, deleted: true }
    }
    surfaces.set(surfaceId, restore({ ...next, revision: surface.revision + 1 }, saved))
  })
  return issues
}

/** Puts back the person's edits once the agent's messages reach the point they were made at. */
function restore(
  surface: OrcaUiSurface,
  saved: ReadonlyMap<string, OrcaUiSavedState>
): OrcaUiSurface {
  const state = saved.get(surface.surfaceId)
  return state && state.base === surface.revision
    ? { ...surface, dataModel: state.dataModel }
    : surface
}

const SAFE_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/

/** Whether an image URL may be drawn: data: images only, so a card never reaches the network. */
export function isOrcaUiSafeImageUrl(url: string): boolean {
  return url.length <= 2 * 1024 * 1024 && SAFE_IMAGE.test(url)
}

/** What a finished surface can't draw: a missing root or child, a cycle, a component Orca lacks. */
export function orcaUiSurfaceIssues(surface: OrcaUiSurface): OrcaUiIssue[] {
  if (surface.deleted) {
    return []
  }
  const issues: OrcaUiIssue[] = []
  const at = (id: string, field: string, message: string): void => {
    const origin = surface.origins.get(id)
    issues.push({
      code: 'VALIDATION_FAILED',
      surfaceId: surface.surfaceId,
      path: origin ? `${origin.path}${field}` : '/',
      message,
      messageIndex: origin?.messageIndex ?? null
    })
  }
  if (!surface.components.has('root')) {
    issues.push({
      code: 'VALIDATION_FAILED',
      surfaceId: surface.surfaceId,
      path: '/',
      message: 'No component has id "root", so nothing renders',
      messageIndex: null
    })
  }
  for (const [id, component] of surface.components) {
    if (ORCA_UI_UNSUPPORTED_COMPONENTS.has(component.component)) {
      at(id, '/component', `${component.component} isn't available in Orca chat cards`)
    }
    if (
      component.component === 'Image' &&
      typeof component.url === 'string' &&
      !isOrcaUiSafeImageUrl(component.url)
    ) {
      at(id, '/url', 'Images must be data:image/…;base64 URLs; cards never load from the network')
    }
    for (const child of orcaUiChildIds(component)) {
      if (!surface.components.has(child)) {
        at(id, '', `References missing component "${child}"`)
      }
    }
  }
  const visiting = new Set<string>()
  const done = new Set<string>()
  const walk = (id: string): void => {
    if (done.has(id)) {
      return
    }
    if (visiting.has(id)) {
      at(id, '', `Component "${id}" contains itself`)
      return
    }
    visiting.add(id)
    const component = surface.components.get(id)
    for (const child of component ? orcaUiChildIds(component) : []) {
      walk(child)
    }
    visiting.delete(id)
    done.add(id)
  }
  walk('root')
  return issues
}
