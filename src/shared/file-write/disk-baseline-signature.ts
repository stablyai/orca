// Two independent FNV lanes plus length reduce collisions that could hide external writes and permit silent overwrite (#7265).
export function getDiskBaselineSignature(content: string): string {
  return new DiskBaselineSignatureBuilder().update(content).digest()
}

/** The same signature fed in pieces, so a large file can be hashed between yields. */
export class DiskBaselineSignatureBuilder {
  private hashA = 2166136261
  private hashB = 84696351
  private length = 0

  update(chunk: string): this {
    let hashA = this.hashA
    let hashB = this.hashB
    for (let i = 0; i < chunk.length; i += 1) {
      const code = chunk.charCodeAt(i)
      hashA ^= code
      hashA = Math.imul(hashA, 16777619)
      hashB = Math.imul(hashB ^ code, 1099511627)
    }
    this.hashA = hashA
    this.hashB = hashB
    this.length += chunk.length
    return this
  }

  digest(): string {
    return `${(this.hashA >>> 0).toString(16)}-${(this.hashB >>> 0).toString(16)}-${this.length.toString(16)}`
  }
}

/** UTF-16 length a disk baseline signature was taken over, or null when it is not one. */
export function diskBaselineSignatureLength(signature: string): number | null {
  const match = /^[0-9a-f]{1,8}-[0-9a-f]{1,8}-([0-9a-f]{1,13})$/.exec(signature)
  if (!match) {
    return null
  }
  const length = Number.parseInt(match[1], 16)
  return Number.isSafeInteger(length) ? length : null
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/** Same FNV lanes over raw bytes, for proving a lossy text signature still names the original bytes. */
export function getRawBytesSignature(bytes: Uint8Array): string {
  let hashA = 2166136261
  let hashB = 84696351
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i]
    hashA ^= byte
    hashA = Math.imul(hashA, 16777619)
    hashB = Math.imul(hashB ^ byte, 1099511627)
  }
  return `raw-${(hashA >>> 0).toString(16)}-${(hashB >>> 0).toString(16)}-${bytes.length.toString(16)}`
}

/** Signature of what disk holds after a UTF-8 write of `content`, which stores each lone surrogate as U+FFFD. */
export function getWrittenContentDiskSignature(content: string): string {
  return getDiskBaselineSignature(content.replace(LONE_SURROGATE, '�'))
}

/** Why sound: each UTF-16 unit takes 1-3 UTF-8 bytes, or up to 4 for a GB18030 legacy read. */
export function textByteSizeCanDecodeToLength(byteSize: number, utf16Length: number): boolean {
  return byteSize >= utf16Length && byteSize <= utf16Length * 4
}
