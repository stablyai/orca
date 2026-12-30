const MAX_COVER_ASPECT_MISMATCH = 2

export function shouldContainCoverThumbnail(
  imageWidth: number,
  imageHeight: number,
  targetWidth = 1,
  targetHeight = 1
): boolean {
  if (imageWidth <= 0 || imageHeight <= 0 || targetWidth <= 0 || targetHeight <= 0) {
    return false
  }
  const ratio = imageWidth / imageHeight / (targetWidth / targetHeight)
  return ratio > MAX_COVER_ASPECT_MISMATCH || ratio < 1 / MAX_COVER_ASPECT_MISMATCH
}
