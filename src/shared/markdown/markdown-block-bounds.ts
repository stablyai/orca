import type { Code, Construct, State } from 'micromark-util-types'

const MAX_CONTAINER_DEPTH = 32
const MAX_TABLE_ROW_CHARS = 16_384
const MAX_TABLE_COLUMNS = 256

// Every valid GFM table delimiter row pairs '-' with '|' or ':'.
export const GFM_TABLE_HINT = /\|[ \t]*:?-+|-+:?[ \t]*\||:-+|-+:/

export function wrapTableConstruct(orig: Construct): Construct {
  return {
    ...orig,
    tokenize(effects, ok, nok) {
      let settled = false
      const doneOk: State = (code) => ((settled = true), ok(code))
      const doneNok: State = (code) => ((settled = true), nok(code))
      let current: State = orig.tokenize.call(this, effects, doneOk, doneNok)
      let chars = 0
      let pipes = 0
      const step: State = (code: Code) => {
        if (code === -5 || code === -4 || code === -3) {
          chars = 0
          pipes = 0
        } else {
          if (code === 124) {
            pipes++
          }
          if (++chars > MAX_TABLE_ROW_CHARS || pipes > MAX_TABLE_COLUMNS) {
            return doneNok(code)
          }
        }
        const next = current(code)
        if (
          settled ||
          !next ||
          next === ok ||
          next === nok ||
          next === doneOk ||
          next === doneNok
        ) {
          return next
        }
        current = next
        return step
      }
      return step
    }
  }
}

export function wrapContainerConstruct(orig: Construct, openContainers: number[]): Construct {
  // Drop entries whose tokens were rolled back by micromark's effects.check() lookahead.
  const syncDepth = (eventsLen: number): number => {
    while (openContainers.length > 0 && (openContainers.at(-1) ?? 0) >= eventsLen) {
      openContainers.pop()
    }
    return openContainers.length
  }
  return {
    ...orig,
    tokenize(effects, ok, nok) {
      if (syncDepth(this.events.length) >= MAX_CONTAINER_DEPTH) {
        return nok
      }
      const enterIndex = this.events.length
      return orig.tokenize.call(
        this,
        effects,
        (code) => (openContainers.push(enterIndex), ok(code)),
        nok
      )
    },
    exit(effects) {
      syncDepth(this.events.length)
      openContainers.pop()
      return orig.exit!.call(this, effects)
    }
  }
}
