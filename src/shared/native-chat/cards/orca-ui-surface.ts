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
import { orcaUiIssue, type OrcaUiIssue } from './orca-ui-block'
import {
  isOrcaUiObject,
  orcaUiGetAt,
  orcaUiPointerSegments,
  orcaUiResolvePath,
  orcaUiSetAt,
  orcaUiWriteInPlace,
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
  /** The action button the person clicked on this revision (see orcaUiChoiceKey). */
  chosen?: string
}

/** The saved-edit key that names a surface's clicked button. Not a JSON Pointer, so it never
 *  writes into the card's data. */
export const ORCA_UI_CHOSEN_KEY = '#chosen'

/** The person's edits to a surface: each value by the pointer it was written at, made when the
 *  agent's messages had reached `base`, the last of them in reply `at`. Saved as edits, not a copy of
 *  the data, so two devices editing different fields both keep theirs and a large agent data model
 *  never rides along. */
export type OrcaUiSavedState = {
  base: number
  at: string
  patches: Readonly<Record<string, OrcaUiJson>>
}

/** Most edited fields one surface keeps. */
const ORCA_UI_MAX_PATCHES = 64

/** The later edit wins: made on the same revision (same count, same last reply) they merge field
 *  by field; otherwise the later one replaces the earlier whole, so a revision's edits never mix
 *  with another's. */
export function orcaUiMergeEdits<Edit extends OrcaUiSavedState>(
  earlier: Edit | undefined,
  later: Edit
): Edit {
  return earlier && earlier.base === later.base && earlier.at === later.at
    ? { ...later, patches: { ...earlier.patches, ...later.patches } }
    : later
}

function cloneJson(value: OrcaUiJson): OrcaUiJson {
  if (Array.isArray(value)) {
    return value.map(cloneJson)
  }
  // fromEntries defines own keys, so a "__proto__" key stays data.
  return isOrcaUiObject(value)
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneJson(item)]))
    : value
}

/** The surface's data with the person's edits written over it. */
function orcaUiWithPatches(
  dataModel: OrcaUiObject,
  patches: Readonly<Record<string, OrcaUiJson>>
): OrcaUiObject {
  const entries = Object.entries(patches)
    .filter(([pointer]) => pointer.startsWith('/'))
    .slice(0, ORCA_UI_MAX_PATCHES)
  if (entries.length === 0) {
    return dataModel
  }
  // One copy, then every edit written into it: a copy per field would copy the model each time.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a JSON round-trip of an OrcaUiObject is an OrcaUiObject.
  const next = JSON.parse(JSON.stringify(dataModel)) as OrcaUiObject
  for (const [pointer, value] of entries) {
    const segments = orcaUiPointerSegments(pointer)
    if (segments && segments.length > 0) {
      // A copy, so a later pointer into this value writes the view, never the saved edit.
      orcaUiWriteInPlace(next, segments, cloneJson(value))
    }
  }
  return next
}

export type OrcaUiSurfaces = Map<string, OrcaUiSurface>

// A fold builds its own surfaces from scratch, so it adds components in place rather than copying
// every map per message: a card streamed one component per message stays linear.
function withComponents(
  surface: OrcaUiSurface,
  components: readonly OrcaUiComponent[],
  messageIndex: number,
  listPath: string
): OrcaUiSurface {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fold surfaces are only built here, with `new Map()`; readonly is the public view.
  const next = surface.components as Map<string, OrcaUiComponent>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above, origins is always a `new Map()` this fold made.
  const origins = surface.origins as Map<string, OrcaUiComponentOrigin>
  components.forEach((component, index) => {
    next.set(component.id, component)
    origins.set(component.id, { messageIndex, path: `${listPath}/${index}` })
  })
  return surface
}

/**
 * Applies one block's messages. Problems the spec names (an update before its createSurface, a
 * second createSurface for a live id) become issues; the rest of the block still applies.
 */
export function applyOrcaUiMessages(
  surfaces: OrcaUiSurfaces,
  messages: readonly OrcaUiMessage[],
  /** Told of each message that changed its surface (not the ones refused as issues). */
  applied?: (message: OrcaUiMessage) => void
): OrcaUiIssue[] {
  const issues: OrcaUiIssue[] = []
  messages.forEach((message, messageIndex) => {
    const fail = (surfaceId: string, text: string, path: string): void => {
      issues.push(orcaUiIssue(text, path, messageIndex, surfaceId))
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
        dataModel: isOrcaUiObject(body.dataModel) ? body.dataModel : {},
        revision: (existing?.revision ?? 0) + 1,
        deleted: false
      }
      surfaces.set(
        body.surfaceId,
        withComponents(created, body.components ?? [], messageIndex, '/createSurface/components')
      )
      applied?.(message)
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
        { ...surface },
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
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: messages come from parsed JSON text, so every value is JSON.
        value === null ? undefined : (value as OrcaUiJson)
      )
      next = { ...surface, dataModel: isOrcaUiObject(written) ? written : {} }
    } else {
      next = { ...surface, deleted: true }
    }
    surfaces.set(surfaceId, { ...next, revision: surface.revision + 1 })
    applied?.(message)
  })
  return issues
}

/** The person's edits drawn over a finished surface, only while it is at the revision they were
 *  made on: the same message count, the last of them in the same reply (`at`), so a rewind that
 *  swaps the update never wears another branch's edits. Applied to the view alone: later agent
 *  updates build on the agent's own data. */
export function orcaUiWithSavedEdits(
  surface: OrcaUiSurface,
  state: OrcaUiSavedState | undefined,
  at: string | undefined
): OrcaUiSurface {
  if (!state || state.base !== surface.revision || state.at !== at) {
    return surface
  }
  const chosen = state.patches[ORCA_UI_CHOSEN_KEY]
  return {
    ...surface,
    dataModel: orcaUiWithPatches(surface.dataModel, state.patches),
    ...(typeof chosen === 'string' ? { chosen } : {})
  }
}

const SAFE_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[A-Za-z0-9+/=\s]+$/

/** Whether an image URL may be drawn: data: images only, so a card never reaches the network. */
export function isOrcaUiSafeImageUrl(url: string): boolean {
  return url.length <= 2 * 1024 * 1024 && SAFE_IMAGE.test(url)
}

/** Most components one surface may draw once shared children and list templates are expanded. */
export const ORCA_UI_MAX_EXPANDED_COMPONENTS = 1500

/**
 * How many components drawing the surface would mount, stopping past the limit. A child id used
 * by several parents mounts once per parent, so a small surface could otherwise mount millions.
 */
export function orcaUiExpandedSize(surface: OrcaUiSurface): number {
  const limit = ORCA_UI_MAX_EXPANDED_COMPONENTS + 1
  const ancestors = new Set<string>()
  let total = 0
  // Walks the tree the renderers draw (templates read their own item's scope), stopping at the
  // limit. A component that contains itself would draw without end, so it counts as over.
  const visit = (id: string, base: readonly string[]): void => {
    const component = surface.components.get(id)
    if (!component || total >= limit) {
      return
    }
    if (ancestors.has(id)) {
      total = limit
      return
    }
    total += 1
    ancestors.add(id)
    const children = component.children
    const templateId =
      isOrcaUiObject(children) && typeof children.componentId === 'string'
        ? children.componentId
        : undefined
    if (templateId !== undefined && isOrcaUiObject(children) && typeof children.path === 'string') {
      const segments = orcaUiResolvePath(base, children.path)
      const items = segments ? orcaUiGetAt(surface.dataModel, segments) : undefined
      const count = Array.isArray(items) ? Math.min(items.length, 200) : 0
      for (let index = 0; index < count && total < limit; index += 1) {
        visit(templateId, [...(segments ?? []), String(index)])
      }
    }
    for (const child of orcaUiChildIds(component)) {
      if (child !== templateId) {
        visit(child, base)
      }
    }
    ancestors.delete(id)
  }
  visit('root', [])
  return Math.min(total, limit)
}

/** What a finished surface can't draw: a missing root or child, a cycle, a component Orca lacks. */
export function orcaUiSurfaceIssues(surface: OrcaUiSurface): OrcaUiIssue[] {
  if (surface.deleted) {
    return []
  }
  const issues: OrcaUiIssue[] = []
  const at = (id: string | null, field: string, message: string): void => {
    const origin = id === null ? undefined : surface.origins.get(id)
    const path = origin ? `${origin.path}${field}` : '/'
    issues.push(orcaUiIssue(message, path, origin?.messageIndex ?? null, surface.surfaceId))
  }
  if (orcaUiExpandedSize(surface) > ORCA_UI_MAX_EXPANDED_COMPONENTS) {
    at(
      null,
      '',
      `The card would draw over ${ORCA_UI_MAX_EXPANDED_COMPONENTS} components once shared children and list templates expand; draw fewer`
    )
  }
  if (!surface.components.has('root')) {
    at(null, '', 'No component has id "root", so nothing renders')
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
