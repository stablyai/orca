import { labelEnd } from 'micromark-core-commonmark'
import { factoryTitle } from 'micromark-factory-title'
import { factoryWhitespace } from 'micromark-factory-whitespace'
import type { Construct, Effects, State } from 'micromark-util-types'
import type { Processor } from 'unified'
import {
  isSpacedFileDestination,
  isWindowsRouteDestination,
  spacedDestinationReader,
  WINDOWS_DRIVE_PREFIX
} from './markdown-spaced-file-destination'

const OPEN_PAREN = 40
const CLOSE_BRACKET = 93
const CLOSE_PAREN = 41

function endDestination(effects: Effects): void {
  effects.exit('chunkString')
  effects.exit('resourceDestinationString')
  effects.exit('resourceDestinationRaw')
  effects.exit('resourceDestination')
}

// The first space may begin a Markdown title or belong to the Windows path.
const titleAfterPath: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    endDestination(effects)
    const end: State = (code) => (code === CLOSE_PAREN ? ok(code) : nok(code))
    const title = factoryTitle(
      effects,
      factoryWhitespace(effects, end),
      nok,
      'resourceTitle',
      'resourceTitleMarker',
      'resourceTitleString'
    )
    return factoryWhitespace(effects, (code) => (code === CLOSE_PAREN ? ok(code) : title(code)))
  }
}

const fileResource = (kind: 'windowsRoute' | 'spaced'): Construct => ({
  partial: true,
  tokenize(effects, ok, nok) {
    const read = spacedDestinationReader()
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
    let beforeSpace = kind === 'windowsRoute'
    const destination: State = (code) => {
      if (beforeSpace && code !== null && (code === 32 || code < 0)) {
        beforeSpace = false
        if (isWindowsRouteDestination(this.sliceSerialize({ start, end: this.now() }))) {
          return effects.attempt(titleAfterPath, finish, destination)(code)
        }
      }
      const step = code === null ? 'none' : read(code)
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
        effects.consume(code)
        return destination
      }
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
