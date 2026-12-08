import { describe, expect, it } from 'vitest'
import { detectBrowserImageMimeType, detectImageFileExtension } from './image-file-signature'

/** An ISO-BMFF `ftyp` box followed by a `meta` box header, as HEIF and AVIF files start. */
function isoMediaImage(majorBrand: string, compatibleBrands: string[]): Uint8Array {
  const ftyp = Buffer.alloc(16 + compatibleBrands.length * 4)
  ftyp.writeUInt32BE(ftyp.length, 0)
  ftyp.write(`ftyp${majorBrand}`, 4, 'latin1')
  compatibleBrands.forEach((brand, index) => ftyp.write(brand, 16 + index * 4, 'latin1'))
  return Buffer.concat([ftyp, Buffer.from([0, 0, 0, 12]), Buffer.from('metaavif', 'latin1')])
}

describe('ISO media image brands', () => {
  it('reads an AVIF under the generic HEIF brand, as ImageMagick and libheif write it', () => {
    const bytes = isoMediaImage('mif1', ['mif1', 'avif', 'miaf'])
    expect(detectImageFileExtension(bytes)).toBe('avif')
    expect(detectBrowserImageMimeType(bytes)).toBe('image/avif')
  })

  it('keeps other HEIF, and brands outside the ftyp box, unsupported', () => {
    for (const bytes of [
      isoMediaImage('mif1', ['mif1', 'heic']),
      // A listed HEVC brand may mean HEVC data, which heic-to rather than the browser must decode.
      isoMediaImage('mif1', ['mif1', 'avif', 'heic']),
      // The `avif` bytes past this ftyp box are not one of its brands.
      isoMediaImage('mif1', ['mif1'])
    ]) {
      expect(detectImageFileExtension(bytes)).toBe('heif')
      expect(detectBrowserImageMimeType(bytes)).toBeNull()
    }
    expect(detectBrowserImageMimeType(isoMediaImage('heic', ['mif1', 'avif']))).toBeNull()
  })
})
