import {
  canonicalPluginPanelIcon,
  PLUGIN_PANEL_ICONS
} from '../contributions/plugin-panel-contribution'
import {
  PLUGIN_PANEL_PATH_ICON_STROKE_VIEW_BOX_MAX,
  pluginPanelPathIconIssue,
  resolvePluginPanelPathIcon
} from '../contributions/plugin-panel-path-icon'
import { PLUGIN_STATUS_BAR_PATH_ICON_SINCE } from '../contributions/plugin-status-bar-item-contribution'
import { stripUnsafeDisplayCharacters } from '../../text/display-text-safety'
import { orcaEngineRangeSchema, satisfiesOrcaEngineRange } from './plugin-manifest-engine-range'
import { isPluginJsonObject } from './plugin-json-object'
import { PLUGIN_PANEL_PATH_ICON_SINCE } from './plugin-schema-field-docs'

const BUILT_IN_ICONS: ReadonlySet<string> = new Set(PLUGIN_PANEL_ICONS)
// Why: warnings quote manifest text into logs and terminals; one line, no control characters.
const CONTROL_CHARACTERS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu

/** Manifest text quoted in a warning, safe to log on one line. */
function loggable(value: string): string {
  return stripUnsafeDisplayCharacters(value.replace(CONTROL_CHARACTERS, ' '))
}

function isObjectIcon(icon: unknown): icon is Record<PropertyKey, unknown> {
  return isPluginJsonObject(icon) && !Array.isArray(icon)
}

function isFileIcon(icon: unknown): icon is string {
  return typeof icon === 'string' && !BUILT_IN_ICONS.has(icon) && /\.svg$/i.test(icon)
}

/** Why the icon cannot be drawn, or null when it is fine or the schema should judge it. Only an
 *  object icon or an `.svg` string falls back; a misspelled name, null, an array or a number
 *  stays a schema error. */
function panelIconIssue(icon: unknown): string | null {
  if (isFileIcon(icon)) {
    return 'file icons are not supported; use icon.path'
  }
  return isObjectIcon(icon) ? pluginPanelPathIconIssue(icon) : null
}

/** `Panel "<title>"`, safe to log on one line; starts every panel warning. */
export function pluginPanelWarningLabel(title: unknown): string {
  return `Panel ${quoted(title)}`
}

type RawEntry = Record<PropertyKey, unknown>

/** A contribution point whose entries take a panel-style icon, and what shows when it is dropped. */
type IconPoint = {
  key: 'panels' | 'statusBarItems'
  label: (entry: RawEntry) => string
  fallback: string
  since: string
}

const quoted = (value: unknown) => `"${typeof value === 'string' ? loggable(value) : ''}"`

const PANEL_ICONS: IconPoint = {
  key: 'panels',
  label: (panel) => pluginPanelWarningLabel(panel.title),
  fallback: 'Showing the puzzle icon instead.',
  since: PLUGIN_PANEL_PATH_ICON_SINCE
}

const STATUS_BAR_ICONS: IconPoint = {
  key: 'statusBarItems',
  label: (item) => `Status bar item ${quoted(item.id)}`,
  fallback: 'Showing it without an icon.',
  since: PLUGIN_STATUS_BAR_PATH_ICON_SINCE
}

function iconWarning(point: IconPoint, entry: RawEntry, reason: string): string {
  return `${point.label(entry)}: icon isn't used (${loggable(reason)}). ${point.fallback}`
}

/** A stroke icon drawn in a large viewBox: Lucide's 2-unit stroke assumes about 24 units. */
function thinStrokeWarning(label: string, icon: unknown): string | null {
  const resolved = resolvePluginPanelPathIcon(icon)
  if (!resolved || resolved.mode !== 'stroke') {
    return null
  }
  const [, , width, height] = resolved.viewBox.split(' ').map(Number)
  if (Math.max(width ?? 0, height ?? 0) <= PLUGIN_PANEL_PATH_ICON_STROKE_VIEW_BOX_MAX) {
    return null
  }
  return `${label}: icon strokes are 2 units wide, sized for a viewBox of about 24, so they look thin in "${resolved.viewBox}". Scale the path to a 24-unit viewBox or use mode "fill".`
}

function rawEntries(raw: unknown, point: IconPoint): unknown[] {
  const entries =
    isPluginJsonObject(raw) && isPluginJsonObject(raw.contributes)
      ? raw.contributes[point.key]
      : undefined
  return Array.isArray(entries) ? entries : []
}

/** Format 1 drops every icon that isn't a built-in name; say so, since the panel shows `puzzle`. */
function legacyPanelIconWarnings(raw: unknown): string[] {
  return rawEntries(raw, PANEL_ICONS).flatMap((panel) => {
    if (!isPluginJsonObject(panel) || panel.icon === undefined) {
      return []
    }
    const { icon } = panel
    if (typeof icon === 'string' && canonicalPluginPanelIcon(icon)) {
      return []
    }
    const reason = isObjectIcon(icon)
      ? 'path icons require manifest format 2'
      : isFileIcon(icon)
        ? 'file icons are not supported; use icon.path with manifest format 2'
        : "isn't a built-in icon name"
    return [iconWarning(PANEL_ICONS, panel, reason)]
  })
}

/** Drops the icons of one point that `issueOf` refuses; the entry itself stays. */
function withDrawableIcons(
  raw: unknown,
  point: IconPoint,
  issueOf: (icon: unknown) => string | null
): { raw: unknown; warnings: string[] } {
  const entries = rawEntries(raw, point)
  if (!isPluginJsonObject(raw) || !isPluginJsonObject(raw.contributes) || entries.length === 0) {
    return { raw, warnings: [] }
  }
  const warnings: string[] = []
  let dropped = false
  const drawable = entries.map((entry: unknown) => {
    if (!isPluginJsonObject(entry)) {
      return entry
    }
    const issue = issueOf(entry.icon)
    if (!issue) {
      const thin = thinStrokeWarning(point.label(entry), entry.icon)
      if (thin) {
        warnings.push(thin)
      }
      return entry
    }
    warnings.push(iconWarning(point, entry, issue))
    dropped = true
    const { icon: _dropped, ...rest } = entry
    return rest
  })
  return dropped
    ? { raw: { ...raw, contributes: { ...raw.contributes, [point.key]: drawable } }, warnings }
    : { raw, warnings }
}

const formatOneStatusBarIconIssue = (icon: unknown) =>
  isObjectIcon(icon) || isFileIcon(icon) ? 'path icons require manifest format 2' : null

/** Drops format 2 panel and status bar icons Orca cannot draw, so the panel shows `puzzle` and
 *  the item its text instead of the whole plugin failing to load, and warns about format 1
 *  icons it drops. */
export function withDrawablePluginPanelIcons(raw: unknown): { raw: unknown; warnings: string[] } {
  if (!isPluginJsonObject(raw)) {
    return { raw, warnings: [] }
  }
  if (raw.manifestVersion !== 2) {
    const items = withDrawableIcons(raw, STATUS_BAR_ICONS, formatOneStatusBarIconIssue)
    return { raw: items.raw, warnings: [...legacyPanelIconWarnings(raw), ...items.warnings] }
  }
  const panels = withDrawableIcons(raw, PANEL_ICONS, panelIconIssue)
  const items = withDrawableIcons(panels.raw, STATUS_BAR_ICONS, panelIconIssue)
  return { raw: items.raw, warnings: [...panels.warnings, ...items.warnings] }
}

/** Why from the raw manifest: a dropped icon never reaches the engine-floor walk, yet Orca
 *  before the path icon release refuses any object or `.svg` icon, failing the whole plugin.
 *  Status bar items first: their release is the newer one. */
export function pluginPanelIconEngineFloorError(raw: unknown): string | null {
  if (!isPluginJsonObject(raw) || raw.manifestVersion !== 2 || !isPluginJsonObject(raw.engines)) {
    return null
  }
  const declared = raw.engines.orca
  if (typeof declared !== 'string' || !orcaEngineRangeSchema.safeParse(declared).success) {
    return null
  }
  for (const point of [STATUS_BAR_ICONS, PANEL_ICONS]) {
    if (satisfiesOrcaEngineRange(declared.slice(2), `>=${point.since}`)) {
      continue
    }
    const index = rawEntries(raw, point).findIndex(
      (entry) => isPluginJsonObject(entry) && (isObjectIcon(entry.icon) || isFileIcon(entry.icon))
    )
    if (index !== -1) {
      return `engines.orca: must be at least >=${point.since}, because contributes.${point.key}[${index}].icon needs Orca ${point.since}`
    }
  }
  return null
}
