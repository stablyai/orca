import type { LeftSidebarPlacement } from '../ui-chrome/ui-chrome-types'

export type LeftSidebarPlacementSettings = {
  /** Where the workspace/bot list docks. Absent means the historical left edge. */
  leftSidebarPlacement?: LeftSidebarPlacement
}
