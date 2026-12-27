import { labelEnd } from 'micromark-core-commonmark'
import type { Construct, State } from 'micromark-util-types'
import type { Processor } from 'unified'
import {
  isSpacedFileDestination,
  spacedDestinationReader
} from './markdown-spaced-file-destination'

const OPEN_PAREN = 40
const CLOSE_BRACKET = 93

/** `(/Application Support/a.png)`, as the tokens Markdown gives `(</Application Support/a.png>)`. */
const spacedResource: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const read = spacedDestinationReader()
    let start = this.now()
    const marker = (code: number): void => {
      effects.enter('resourceMarker')
      effects.consume(code)
      effects.exit('resourceMarker')
    }
    const destination: State = (code) => {
      const step = code === null ? 'none' : read(code)
      if (code === null || step === 'none') {
        return nok(code)
      }
      if (step === 'more') {
        effects.consume(code)
        return destination
      }
      if (!isSpacedFileDestination(this.sliceSerialize({ start, end: this.now() }))) {
        return nok(code)
      }
      effects.exit('chunkString')
      effects.exit('resourceDestinationString')
      effects.exit('resourceDestinationRaw')
      effects.exit('resourceDestination')
      marker(code)
      effects.exit('resource')
      return ok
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
}

/** Markdown's own `]`, which tries a spaced file path only where `(…)` is no Markdown destination. */
const labelEndWithSpacedFiles: Construct = {
  ...labelEnd,
  name: 'labelEndWithSpacedFiles',
  tokenize(effects, ok, nok) {
    return labelEnd.tokenize.call(
      this,
      {
        ...effects,
        attempt: (constructs, found, missing) =>
          effects.attempt(constructs, found, effects.attempt(spacedResource, found, missing))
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
