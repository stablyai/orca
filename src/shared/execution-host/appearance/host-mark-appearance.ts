import {
  DEFAULT_REPO_BADGE_COLOR,
  REPO_COLORS,
  normalizeRepoBadgeColor
} from '../../repository/appearance/repo-badge-color'
import type { ExecutionHostId } from '../execution-host'
import type { HostSettingOverrides } from '../host-setting-overrides'
import { sanitizeHostMonogram, suggestHostMonogram } from './host-monogram'

export type HostMarkAppearance = {
  /** Fill of the host tile. */
  color: string
  /** Single uppercase character knocked out of the tile. */
  monogram: string
}

export type HostMarkInput = {
  id: ExecutionHostId
  label: string
  /** Runtime and WSL hosts share one sort key (createdAt); SSH targets use their generation. */
  group: 'runtime' | 'ssh'
  order: number
}

export type HostMarkOverrides =
  | Partial<Record<ExecutionHostId, HostSettingOverrides>>
  | null
  | undefined

/** Neutral is the stored default, so it means "pick for me" rather than an explicit choice. */
export function explicitHostMarkColor(value: unknown): string | null {
  const normalized = normalizeRepoBadgeColor(value)
  return normalized && normalized !== DEFAULT_REPO_BADGE_COLOR ? normalized : null
}

const GROUP_ORDER: Record<HostMarkInput['group'], number> = { runtime: 0, ssh: 1 }
/** Grey reads as "no color picked", so Auto always lands on a real color while one is free. */
const AUTO_PALETTE = REPO_COLORS.filter((color) => color !== DEFAULT_REPO_BADGE_COLOR)

/**
 * Resolve every host's tile so remote hosts stay tellable apart. Kinds are sorted separately
 * (runtime/WSL by creation, SSH by registration generation) so adding a host never recolors the ones
 * the user already knows. Auto starts at the host's own palette slot and probes forward, so picking
 * a color for one host does not shift the hue of every host after it.
 */
export function resolveHostMarkAppearances(
  hosts: readonly HostMarkInput[],
  overrides: HostMarkOverrides
): Map<ExecutionHostId, HostMarkAppearance> {
  const ordered = [...hosts].sort(
    (a, b) =>
      GROUP_ORDER[a.group] - GROUP_ORDER[b.group] || a.order - b.order || a.id.localeCompare(b.id)
  )
  const override = (host: HostMarkInput): HostSettingOverrides | undefined => overrides?.[host.id]
  const explicitColor = (host: HostMarkInput): string | null =>
    explicitHostMarkColor(override(host)?.markColor)

  const usedColors = new Set(
    ordered.map(explicitColor).filter((color): color is string => color !== null)
  )

  const taken = new Set<string>()
  for (const host of ordered) {
    const chosen = sanitizeHostMonogram(override(host)?.monogram)
    if (chosen) {
      taken.add(chosen)
    }
  }

  const result = new Map<ExecutionHostId, HostMarkAppearance>()
  ordered.forEach((host, slot) => {
    let color = explicitColor(host)
    if (!color) {
      for (let step = 0; step < AUTO_PALETTE.length; step += 1) {
        const candidate = AUTO_PALETTE[(slot + step) % AUTO_PALETTE.length]
        if (!usedColors.has(candidate)) {
          color = candidate
          break
        }
      }
      color ??= DEFAULT_REPO_BADGE_COLOR
    }
    usedColors.add(color)
    const monogram =
      sanitizeHostMonogram(override(host)?.monogram) ?? suggestHostMonogram(host.label, taken)
    taken.add(monogram)
    result.set(host.id, { color, monogram })
  })
  return result
}
