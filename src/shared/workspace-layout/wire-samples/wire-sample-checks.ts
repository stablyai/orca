// Reads recorded or live wire samples with a given build's readers and reports every mismatch.
// Imports nothing so the release lane can bundle it with an older release's readers.

export type WireSampleReaders = {
  parseApplyParams: (params: unknown) => boolean
  readFrame: (raw: unknown) => { type: string } | null
  applyRecordChange: (before: unknown, change: unknown) => unknown
  toWorkspace: (layout: unknown) => unknown
}

export type WireSampleRecording = {
  'layout-apply': { params: { command: { type: string } } }[]
  'layout-frames': { type: string }[]
  'layout-reads': ({ layout: unknown; workspace: unknown } | null)[]
}

/** The first path where two JSON values differ, or null when they are equal. */
export function firstJsonDifference(actual: unknown, expected: unknown, path = '$'): string | null {
  if (Object.is(actual, expected)) {
    return null
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    if (actual.length !== expected.length) {
      return `${path}.length: ${actual.length} != ${expected.length}`
    }
    for (let index = 0; index < actual.length; index++) {
      const difference = firstJsonDifference(actual[index], expected[index], `${path}[${index}]`)
      if (difference) {
        return difference
      }
    }
    return null
  }
  if (isObject(actual) && isObject(expected)) {
    const keys = new Set([...Object.keys(actual), ...Object.keys(expected)])
    for (const key of [...keys].sort()) {
      const difference = firstJsonDifference(actual[key], expected[key], `${path}.${key}`)
      if (difference) {
        return difference
      }
    }
    return null
  }
  return `${path}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function framePayload(frame: unknown, key: 'workspaces' | 'layout' | 'key'): unknown {
  return isObject(frame) ? frame[key] : undefined
}

/** Fold the frame stream for `key` and compare the held layout and its workspace after every frame. */
export function checkWireRecording(
  readers: WireSampleReaders,
  recording: WireSampleRecording,
  key: string
): string[] {
  const failures: string[] = []
  for (const request of recording['layout-apply']) {
    if (!readers.parseApplyParams(request.params)) {
      failures.push(`layout.apply ${request.params.command.type} did not parse`)
    }
  }
  let layout: unknown
  recording['layout-frames'].forEach((raw, index) => {
    const at = `frame ${index} (${raw.type})`
    const frame = readers.readFrame(raw)
    if (frame?.type !== raw.type) {
      failures.push(`${at} did not read`)
      return
    }
    try {
      const workspaces = framePayload(frame, 'workspaces')
      if (frame.type === 'snapshot' && Array.isArray(workspaces)) {
        layout = workspaces.find((entry) => framePayload(entry, 'key') === key)?.layout
      } else if (frame.type === 'records' && Array.isArray(workspaces)) {
        for (const change of workspaces) {
          if (framePayload(change, 'key') === key) {
            layout = readers.applyRecordChange(layout, change)
          }
        }
      } else if (frame.type === 'workspace' && framePayload(frame, 'key') === key) {
        layout = framePayload(frame, 'layout')
      } else if (frame.type === 'removed' && framePayload(frame, 'key') === key) {
        layout = undefined
      }
    } catch (error) {
      failures.push(`${at} did not fold: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    const expected = recording['layout-reads'][index]
    if (expected === undefined) {
      failures.push(`${at} has no recorded read`)
    } else if (expected === null) {
      if (layout !== undefined) {
        failures.push(`${at} still holds a layout after removal`)
      }
    } else if (layout === undefined) {
      failures.push(`${at} holds no layout`)
    } else {
      const layoutDifference = firstJsonDifference(layout, expected.layout)
      let workspaceDifference: string | null
      try {
        workspaceDifference = firstJsonDifference(readers.toWorkspace(layout), expected.workspace)
      } catch (error) {
        workspaceDifference = `a reader error: ${error instanceof Error ? error.message : String(error)}`
      }
      if (layoutDifference) {
        failures.push(`${at} layout differs at ${layoutDifference}`)
      }
      if (workspaceDifference) {
        failures.push(`${at} workspace differs at ${workspaceDifference}`)
      }
    }
  })
  return failures
}
