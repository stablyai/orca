import { labelEnd } from 'micromark-core-commonmark'
import { factoryTitle } from 'micromark-factory-title'
import { factoryWhitespace } from 'micromark-factory-whitespace'
import type { Construct, Effects, State } from 'micromark-util-types'
import type { Processor } from 'unified'
import {
  hasWindowsFileTail,
  isSpacedFileDestination,
  isWindowsRouteDestination,
  spacedDestinationReader,
  WINDOWS_DRIVE_PREFIX
} from './markdown-spaced-file-destination'

const OPEN_PAREN = 40
const CLOSE_BRACKET = 93
const CLOSE_PAREN = 41
const DOT = 46

function endDestination(effects: Effects): void {
  effects.exit('chunkString')
  effects.exit('resourceDestinationString')
  effects.exit('resourceDestinationRaw')
  effects.exit('resourceDestination')
}

const escapedClose: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const start = this.now()
    const check: State = (code) => {
      const text = this.sliceSerialize({ start, end: this.now() })
      return hasWindowsFileTail(text, 1, text.length) ? ok(code) : nok(code)
    }
    const afterDot: State = (code) => {
      if (code === null || code < 0) {
        return check(code)
      }
      effects.consume(code)
      return check
    }
    const afterClose: State = (code) => {
      if (code !== DOT && code !== CLOSE_PAREN) {
        return check(code)
      }
      effects.consume(code)
      return code === DOT ? afterDot : check
    }
    const tail: State = (code) => {
      if (code === null || code < 0) {
        return nok(code)
      }
      effects.consume(code)
      return code === CLOSE_PAREN ? afterClose : tail
    }
    return (code) => {
      effects.consume(code)
      return tail
    }
  }
}

// A second opening parenthesis before the same unescaped close cannot rescue a failed title.
function titleAfterPath(): Construct {
  let failedUntil = 0
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      endDestination(effects)
      return factoryWhitespace(effects, (code) => {
        if (code === CLOSE_PAREN) {
          return ok(code)
        }
        const paren = code === OPEN_PAREN
        if (paren && this.now().offset < failedUntil) {
          return nok(code)
        }
        const fail: State = (next) => {
          if (paren) {
            failedUntil = this.now().offset
          }
          return nok(next)
        }
        const end: State = (next) => (next === CLOSE_PAREN ? ok(next) : fail(next))
        return factoryTitle(
          effects,
          factoryWhitespace(effects, end),
          fail,
          'resourceTitle',
          'resourceTitleMarker',
          'resourceTitleString'
        )(code)
      })
    }
  }
}

const fileResource = (kind: 'windowsRoute' | 'spaced'): Construct => ({
  partial: true,
  tokenize(effects, ok, nok) {
    const read = spacedDestinationReader()
    let title = kind === 'windowsRoute' ? titleAfterPath() : undefined
    let prefix = ''
    let start = this.now()
    const marker = (code: number): void => {
      effects.enter('resourceMarker')
      effects.consume(code)
      effects.exit('resourceMarker')
    }
    const finish: State = (code) => {
      if (code !== CLOSE_PAREN) {
        return nok(code)
      }
      marker(code)
      effects.exit('resource')
      return ok
    }
    const destination: State = (code) => {
      const step = code === null ? 'none' : read(code, !!title)
      if (step === 'title' && title) {
        const candidate = title
        const fallback = code === 32 ? consume : nok
        const accept: State = (space) => {
          // Check the full prefix only once, even with many title-like parts in a filename.
          title = undefined
          return isWindowsRouteDestination(this.sliceSerialize({ start, end: this.now() }))
            ? effects.attempt(candidate, finish, nok)(space)
            : fallback(space)
        }
        return effects.check(candidate, accept, fallback)(code)
      }
      if (code === null || step === 'none') {
        return nok(code)
      }
      if (step === 'more') {
        if (kind === 'windowsRoute' && prefix.length < 3) {
          prefix += String.fromCharCode(code)
          if (prefix.length === 3 && !WINDOWS_DRIVE_PREFIX.test(prefix)) {
            return nok(code)
          }
        }
        return consume(code)
      }
      return step === 'escapedEnd' && kind === 'windowsRoute'
        ? effects.check(escapedClose, consume, close)(code)
        : close(code)
    }
    const consume: State = (code) => {
      effects.consume(code)
      return destination
    }
    const close: State = (code) => {
      const accepts = kind === 'windowsRoute' ? isWindowsRouteDestination : isSpacedFileDestination
      if (!accepts(this.sliceSerialize({ start, end: this.now() }))) {
        return nok(code)
      }
      endDestination(effects)
      return finish(code)
    }
    return (code) => {
      if (code !== OPEN_PAREN) {
        return nok(code)
      }
      effects.enter('resource')
      marker(code)
      return (next) => {
        if (next === null || next <= 32 || next === 41) {
          return nok(next)
        }
        start = this.now()
        effects.enter('resourceDestination')
        effects.enter('resourceDestinationRaw')
        effects.enter('resourceDestinationString')
        effects.enter('chunkString', { contentType: 'string' })
        return destination(next)
      }
    }
  }
})

const windowsRouteResource = fileResource('windowsRoute')
const spacedResource = fileResource('spaced')

// Only Windows route groups take precedence over a valid Markdown destination.
const labelEndWithSpacedFiles: Construct = {
  ...labelEnd,
  name: 'labelEndWithSpacedFiles',
  tokenize(effects, ok, nok) {
    return labelEnd.tokenize.call(
      this,
      {
        ...effects,
        attempt: (constructs, found, missing) => {
          const fallback = effects.attempt(spacedResource, found, missing)
          const markdown = effects.attempt(constructs, found, fallback)
          return effects.attempt(windowsRouteResource, found, markdown)
        }
      },
      ok,
      nok
    )
  }
}

/** Agent text only: other hosts show `[a](/my file.png)` as text, so their bodies must too. */
export function remarkSpacedFileDestinations(this: Processor): void {
  ;(this.data().micromarkExtensions ??= []).push({
    disable: { null: ['labelEnd'] },
    text: { [CLOSE_BRACKET]: labelEndWithSpacedFiles }
  })
}
