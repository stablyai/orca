export const COMPUTER_ERROR_CODES = {
  app_not_found: 'app_not_found',
  app_blocked: 'app_blocked',
  app_launch_failed: 'app_launch_failed',
  system_shortcut_blocked: 'system_shortcut_blocked',
  window_not_found: 'window_not_found',
  window_not_focused: 'window_not_focused',
  background_unavailable: 'background_unavailable',
  window_stale: 'window_stale',
  provider_incompatible: 'provider_incompatible',
  unsupported_capability: 'unsupported_capability',
  permission_denied: 'permission_denied',
  screen_locked: 'screen_locked',
  element_not_found: 'element_not_found',
  element_not_clickable: 'element_not_clickable',
  element_not_enabled: 'element_not_enabled',
  action_not_supported: 'action_not_supported',
  value_not_settable: 'value_not_settable',
  invalid_argument: 'invalid_argument',
  action_timeout: 'action_timeout',
  verification_failed: 'verification_failed',
  screenshot_failed: 'screenshot_failed',
  accessibility_error: 'accessibility_error'
} as const

export type ComputerErrorCode = keyof typeof COMPUTER_ERROR_CODES

// Keep in sync with SessionLockProbe.lockedMessage in the macOS helper.
export const COMPUTER_SCREEN_LOCKED_MESSAGE =
  "The Mac's screen is locked or asleep, so Orca can't see or control windows. Wake and unlock the Mac, then retry."

export type ComputerAppQuery = string

export type ComputerAppInfo = {
  name: string
  bundleId: string | null
  pid: number
}

export type ComputerWindowInfo = {
  id?: number | null
  index?: number | null
  title: string
  x?: number | null
  y?: number | null
  width: number
  height: number
  isMinimized?: boolean | null
  isOffscreen?: boolean | null
  screenIndex?: number | null
  platform?: Record<string, unknown>
}

export type ComputerSnapshotData = {
  id: string
  app: ComputerAppInfo
  window: ComputerWindowInfo
  coordinateSpace: 'window'
  treeText: string
  elementCount: number
  focusedElementId: number | null
  // Elements rendered with the `(disabled)` trait; a label can hold the same text. Absent from older hosts.
  disabledElementIndexes?: number[]
  // Present only when treeText is the subtree of this element, read with rootElementIndex.
  rootElementIndex?: number
  // Present only when treeText is a diff against the previous snapshot of the same window.
  treeDiff?: {
    baseSnapshotId: string
    changed: number
    added: number
    removed: number
  }
  truncation?: {
    truncated: boolean
    maxNodes?: number
    maxDepth?: number
    maxDepthReached?: boolean
  }
}

export type ComputerScreenshotData = {
  data?: string
  format: 'png' | 'jpeg'
  width: number
  height: number
  scale: number
  path?: string
  dataOmitted?: boolean
  expiresAt?: string
}

export type ComputerScreenshotMetadata = {
  engine?: 'screenCaptureKit' | 'cgWindowList' | 'unknown'
  windowId?: number | null
}

export type ComputerScreenshotStatus =
  | { state: 'captured'; metadata?: ComputerScreenshotMetadata }
  | { state: 'skipped'; reason: 'no_screenshot_flag' }
  | {
      state: 'failed'
      code: ComputerErrorCode
      message: string
      metadata?: ComputerScreenshotMetadata
    }

export type ComputerScrollPosition = {
  axis: 'vertical' | 'horizontal'
  before: number
  after: number
}

export type ComputerActionMetadata = {
  path: 'accessibility' | 'synthetic' | 'clipboard'
  actionName?: string | null
  fallbackReason?: string | null
  targetWindowId?: number | null
  targetWindowIndex?: number | null
  /** Window-local points at pointer delivery; an AX action without a pointer has no location. */
  clickPoint?: ComputerClickPoint
  // Absent from providers that predate background input (Linux, older Windows and macOS helpers).
  delivery?: 'background' | 'foreground'
  // Present when scroll observed a scroll bar before and after the action.
  scrollPosition?: ComputerScrollPosition
  verification?: ComputerActionVerification
}

export type ComputerActionVerification =
  | {
      state: 'verified'
      property: 'focusedText' | 'elementText' | 'selection' | 'value' | 'scrollPosition'
    }
  | {
      state: 'unverified'
      reason:
        | 'synthetic_input'
        | 'clipboard_paste'
        | 'accessibility_action_unasserted'
        | 'provider_unavailable'
        | 'readback_unsupported'
        | 'window_changed'
        | 'value_mismatch'
        // The accessibility call succeeded but the window and the app's windows looked the same about a second later.
        | 'suspected_noop'
        // Typed or pasted text was read back and the focused field does not hold what inserting it should produce.
        | 'text_mismatch'
        // Scroll moved the scroll bar opposite the requested direction.
        | 'scroll_direction_mismatch'
      // Only on value_mismatch from a non-secure field; results never repeat the requested value.
      actualPreview?: string | null
    }

export type ComputerSnapshotResult = {
  snapshot: ComputerSnapshotData
  screenshot: ComputerScreenshotData | null
  screenshotStatus: ComputerScreenshotStatus
}

export type ComputerActionResult = ComputerSnapshotResult & {
  action?: ComputerActionMetadata
}

export type ComputerProviderCapabilities = {
  platform: NodeJS.Platform
  provider: string
  providerVersion: string
  protocolVersion: number
  supports: {
    apps: {
      list: boolean
      bundleIds: boolean
      pids: boolean
      // Starts a closed app without taking the foreground. Absent from providers that predate launch-app.
      launch?: boolean
    }
    windows: {
      list: boolean
      targetById: boolean
      targetByIndex: boolean
      focus: boolean
      moveResize: boolean
    }
    observation: {
      screenshot: boolean
      annotatedScreenshot: boolean
      elementFrames: boolean
      ocr: boolean
      // Absent from runtimes that predate action-result tree diffs.
      treeDiff?: boolean
      // Tree lines mark disabled elements with a `(disabled)` trait. Absent from older Linux and Windows providers.
      disabledState?: boolean
    }
    actions: {
      click: boolean
      typeText: boolean
      // Absent from providers that predate element-targeted typing; they type at focus and ignore the element.
      typeTextElement?: boolean
      pressKey: boolean
      hotkey: boolean
      pasteText: boolean
      scroll: boolean
      drag: boolean
      setValue: boolean
      performAction: boolean
    }
    surfaces: {
      menus: boolean
      dialogs: boolean
      dock: boolean
      menubar: boolean
    }
    // Absent from providers that predate background input.
    input?: {
      background: boolean
    }
  }
}

export type ComputerWindowListWindow = ComputerWindowInfo & {
  app: ComputerAppInfo
  index: number
  isMain?: boolean | null
}

export type ComputerListWindowsResult = {
  app: ComputerAppInfo
  windows: ComputerWindowListWindow[]
}

export type ComputerLaunchAppResult = {
  app: ComputerAppInfo & { pid: number }
  // False when the app was already running and was left as it was.
  launched: boolean
  // Measured after the launch: 'foreground' when the app ended up frontmost.
  delivery: 'background' | 'foreground'
}

export type ComputerListAppsResult = {
  apps: (ComputerAppInfo & {
    // macOS: the app has no Dock icon; it is listed only while it shows a window.
    accessory?: boolean
    isRunning: boolean
    lastUsedAt: string | null
    useCount: number | null
  })[]
}

/** What a live preview shows: the target window alone, or the whole display showing it. */
export type ComputerLivePreviewScope = 'window' | 'display'

type ComputerRect = { x: number; y: number; width: number; height: number }
/** A fraction of a frame, 0 to 1 on each axis. */
export type ComputerFrameRect = ComputerRect

export type ComputerClickPoint = {
  x: number
  y: number
  windowId: number
  windowWidth: number
  windowHeight: number
  at: number
}

export const COMPUTER_PREVIEW_CLICK_MS = 1_000
export type ComputerPreviewClick = { x: number; y: number; at: number }

/** The macOS helper's live-preview capture: the window without its native title bar, or its whole display; none when it is off screen. */
export type ComputerWindowCapture = {
  title: string
  isOffscreen: boolean
  screenshot?: Pick<ComputerScreenshotData, 'format' | 'width' | 'height'> & { data: string }
  /** Display captures only: where the window sits in the frame. */
  windowFrame?: ComputerFrameRect
  /** Actual encoded area in window-local points, before downsampling. It can extend outside the window. */
  captureArea?: ComputerRect & { windowWidth: number; windowHeight: number }
}

/** The window a chat's agent last used through `orca computer`, as its host saw it. */
export type ComputerLivePreviewTarget = {
  /** Changes only when the chat moves to another window, so a frame names the target it shows. */
  revision: number
  appName: string
  windowTitle: string
  /** How long ago, on the host's clock, the agent last used this window. */
  ageMs: number
}

export type ComputerLivePreviewState =
  /** This chat has not used computer use on this host, or its target expired. */
  | { state: 'idle' }
  /** `frame` is absent when only the target was asked for, or the target just moved. */
  | {
      state: 'live'
      target: ComputerLivePreviewTarget
      frame?: {
        src: string
        width: number
        height: number
        windowFrame?: ComputerFrameRect
        click?: ComputerPreviewClick
      }
    }
  | {
      state: 'unavailable'
      target: ComputerLivePreviewTarget
      reason:
        | 'window_closed'
        | 'window_hidden'
        | 'permission_denied'
        | 'unsupported'
        | 'capture_failed'
    }
