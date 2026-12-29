/** React #185 trips a root-global counter; the next setState fiber throws, so the catching boundary is only a commit-order bystander. */

/** React DOM 19.2.x root-global NESTED_UPDATE_LIMIT; derive diagnostic commit thresholds from this value. */
export const REACT_NESTED_UPDATE_LIMIT = 50

export const UNRELIABLE_BOUNDARY_ATTRIBUTION = 'unreliable'
export type CrashReportAttribution = typeof UNRELIABLE_BOUNDARY_ATTRIBUTION

export const CRASH_REPORT_ATTRIBUTION_DETAIL_KEY = 'attribution'
export const CRASH_REPORT_ATTRIBUTION_NOTE_DETAIL_KEY = 'attribution_note'

// Keep under the 240-char detail cap so the note is never truncated mid-sentence.
export const UNRELIABLE_BOUNDARY_ATTRIBUTION_NOTE =
  'React #185: the throw lands on whichever component called setState next after a root-global counter tripped, so boundary_id and component_stack name a bystander. Do not cluster these reports by boundary_id.'

// #185 only: require a non-digit after 185 so #1850+ and #18 never match.
const REACT_UPDATE_DEPTH_ERROR =
  /Minified React error #185(?!\d)|errors\/185(?!\d)|invariant=185(?!\d)|Maximum update depth exceeded/

function messageOf(error: unknown): string {
  if (typeof error === 'string') {
    return error
  }
  if (error instanceof Error) {
    return error.message
  }
  if (error && typeof error === 'object' && typeof (error as Error).message === 'string') {
    return (error as Error).message
  }
  return ''
}

const REACT_RENDER_LOOP =
  /Minified React error #301(?!\d)|errors\/301(?!\d)|invariant=301(?!\d)|Too many re-renders/

export function reactLoopCode(error: unknown): 185 | 301 | undefined {
  const message = messageOf(error)
  if (REACT_UPDATE_DEPTH_ERROR.test(message)) {
    return 185
  }
  return REACT_RENDER_LOOP.test(message) ? 301 : undefined
}

export function getReactErrorBoundaryAttribution(
  error: unknown
): CrashReportAttribution | undefined {
  return reactLoopCode(error) === 185 ? UNRELIABLE_BOUNDARY_ATTRIBUTION : undefined
}
