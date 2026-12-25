export const ORCHESTRATION_RUN_PAGE_LIMIT = 100
export const ORCHESTRATION_TRACE_DISPATCH_LIMIT = 100
export const ORCHESTRATION_TRACE_RUN_ID = /^run_[a-f0-9]{12}$/
// OTLP stores epoch nanoseconds in an unsigned 64-bit integer.
export const MAX_TRACE_TIME_MS = 18_446_744_073_709
