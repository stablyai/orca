// The link an agent writes to a worker it started: `[words](dispatch:<id>)`.
const WORKER_TARGET = /^dispatch:([\w-]{1,128})$/

/** The Dispatch a `dispatch:<id>` link target names, else null. */
export function workerReferenceDispatchId(target: string | null | undefined): string | null {
  return WORKER_TARGET.exec(target ?? '')?.[1] ?? null
}
