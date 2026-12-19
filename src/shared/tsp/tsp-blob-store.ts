// Content-addressed blobs a program uploads with the `b` verb, evicted least recently used over a byte budget.
import { sha256 } from '@noble/hashes/sha2'
import { bytesToHex } from '@noble/hashes/utils'
import type { TspBlob } from './tsp-document-contract'

export const TSP_MAX_BLOB_BYTES = 16 * 1024 * 1024
export const TSP_BLOB_BUDGET_BYTES = 256 * 1024 * 1024

export class TspBlobStore {
  /** Map order is recency order: oldest first. */
  readonly #blobs = new Map<string, TspBlob>()
  readonly #budget: number
  #bytes = 0

  constructor(budget = TSP_BLOB_BUDGET_BYTES) {
    this.#budget = budget
  }

  /** Stores `bytes` under the lowercase hex SHA-256 the protocol addresses them by. */
  put(mime: string, bytes: Uint8Array): string {
    const id = bytesToHex(sha256(bytes))
    this.#delete(id)
    this.#blobs.set(id, { mime, bytes })
    this.#bytes += bytes.byteLength
    for (const [oldest, blob] of this.#blobs) {
      if (this.#bytes <= this.#budget || oldest === id) {
        break
      }
      this.#blobs.delete(oldest)
      this.#bytes -= blob.bytes.byteLength
    }
    return id
  }

  get(id: string): TspBlob | undefined {
    return this.#blobs.get(id)
  }

  /** A `blobs` query counts as use of the blobs it asks about. */
  touch(id: string): boolean {
    const blob = this.#blobs.get(id)
    if (!blob) {
      return false
    }
    this.#blobs.delete(id)
    this.#blobs.set(id, blob)
    return true
  }

  #delete(id: string): void {
    const blob = this.#blobs.get(id)
    if (blob) {
      this.#blobs.delete(id)
      this.#bytes -= blob.bytes.byteLength
    }
  }
}
