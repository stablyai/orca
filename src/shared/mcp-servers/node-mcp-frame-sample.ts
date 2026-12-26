const SAMPLE_BYTES = 512

/** Copies the edges of a frame that already exceeded the relay's buffering limit. */
export class OversizedMcpFrameSample {
  readonly head: Buffer
  readonly tail = Buffer.alloc(SAMPLE_BYTES)

  constructor(chunks: readonly Buffer[]) {
    this.head = Buffer.concat(chunks, SAMPLE_BYTES)
    let start = SAMPLE_BYTES
    for (let i = chunks.length - 1; i >= 0 && start > 0; i--) {
      const suffix = chunks[i]!.subarray(-start)
      start -= suffix.length
      suffix.copy(this.tail, start)
    }
  }

  append(chunk: Buffer): void {
    const suffix = chunk.subarray(-SAMPLE_BYTES)
    this.tail.copyWithin(0, suffix.length)
    suffix.copy(this.tail, SAMPLE_BYTES - suffix.length)
  }
}
