import { createStreamingJsonParser, type JsonToken } from './streaming-json-parser'

export type { JsonToken }

/** Bounds token batches while preserving caller-owned UTF-8 decoding. */
export function createJsonTokenReader(
  consume: (token: JsonToken) => void,
  batchCodeUnits = 64 * 1024,
  retainScalar?: () => boolean,
  maxDepth?: number
): {
  write: (text: string) => void
  end: () => void
} {
  if (!Number.isSafeInteger(batchCodeUnits) || batchCodeUnits < 1) {
    throw new RangeError('JSON token batch size must be a positive safe integer')
  }
  let consumerFailed = false
  const shouldRetainScalar =
    retainScalar === undefined
      ? undefined
      : (): boolean => {
          try {
            return retainScalar()
          } catch (error) {
            consumerFailed = true
            throw error
          }
        }
  const parser = createStreamingJsonParser({
    streamValues: false,
    packKeys: true,
    packStrings: true,
    packNumbers: true,
    ...(shouldRetainScalar !== undefined ? { shouldRetainScalar } : {}),
    ...(maxDepth !== undefined ? { maxDepth } : {})
  })
  const dispatch = (token: JsonToken): void => {
    try {
      consume(token)
    } catch (error) {
      consumerFailed = true
      throw error
    }
  }
  function runWrite(input: string): void {
    consumerFailed = false
    try {
      parser.write(input, dispatch)
    } catch (error) {
      if (!consumerFailed && error instanceof Error) {
        throw new SyntaxError(error.message)
      }
      throw error
    }
  }
  function runEnd(): void {
    consumerFailed = false
    try {
      parser.end(dispatch)
    } catch (error) {
      if (!consumerFailed && error instanceof Error) {
        throw new SyntaxError(error.message)
      }
      throw error
    }
  }
  return {
    write(text) {
      if (text.length <= batchCodeUnits) {
        runWrite(text)
        return
      }
      for (let offset = 0; offset < text.length; offset += batchCodeUnits) {
        runWrite(text.slice(offset, offset + batchCodeUnits))
      }
    },
    end() {
      runEnd()
    }
  }
}
