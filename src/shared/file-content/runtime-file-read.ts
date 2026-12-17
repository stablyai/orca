import type { RasterImageDimensions } from '../file-preview/raster-image-dimensions'

export type RuntimeFileReadResult = {
  worktree: string
  relativePath: string
  content: string
  truncated: boolean
  byteLength: number
  /** True when legacy text was auto-detected; saves still need conversion consent. */
  decodedLegacy?: true
}

export type RuntimeFilePreviewResult = {
  content: string
  isBinary: boolean
  isImage?: boolean
  mimeType?: string
  imageDimensions?: RasterImageDimensions
  /** True when legacy text was auto-detected; saves still need conversion consent. */
  decodedLegacy?: true
}

export type RuntimeFileReadChunkResult = {
  contentBase64: string
  bytesRead: number
  eof: boolean
  size?: number
  mtime?: number
  ctime?: number
}
