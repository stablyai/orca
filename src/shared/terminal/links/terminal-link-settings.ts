import {
  DEFAULT_FILE_LINK_OPEN_PLACEMENT,
  type FileLinkOpenPlacement
} from '../../file-links/file-link-open-placement'

export type TerminalLinkSettings = {
  /** Show link actions on plain click in the terminal and chat; off restores modifier-click-only terminal links. */
  terminalLinkActionPopoverEnabled?: boolean
  /** Plain-click behavior for terminal links; optional for profiles saved before this setting existed. */
  terminalLinkClickBehavior?: 'actions' | 'open' | 'none'
  /** Middle mouse URL behavior; defaults to opening the primary routed destination. */
  terminalUrlMiddleClickBehavior?: 'open' | 'actions' | 'none'
  /** Where terminal and chat file links open by default; absent preserves split-right placement. */
  fileLinkOpenPlacement?: FileLinkOpenPlacement
}

export const DEFAULT_TERMINAL_LINK_SETTINGS = {
  terminalLinkActionPopoverEnabled: true,
  terminalLinkClickBehavior: 'actions',
  terminalUrlMiddleClickBehavior: 'open',
  fileLinkOpenPlacement: DEFAULT_FILE_LINK_OPEN_PLACEMENT
} satisfies Required<TerminalLinkSettings>
