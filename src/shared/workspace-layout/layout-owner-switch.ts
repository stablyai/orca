// COMPAT(layout-owner): the startup switch; remove after the window-owned path is deleted, with every ORCA_LAYOUT_OWNER_IS_MAIN read.
// Centralize the layout owner so all branch points are searchable; main enables the new path.
// Read once per process from the internal startup setting (layout-owner-startup.ts); on by default on multiwindow.
import { readStartupLayoutOwner } from './layout-owner-startup'

export const ORCA_LAYOUT_OWNER_IS_MAIN =
  readStartupLayoutOwner(globalThis, (message) => console.warn(message)) === 'main'
