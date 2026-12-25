export type EmulatorCaptureHandle = { captureId: string; byteLength: number }

export type EmulatorCaptureChunk = { contentBase64: string; bytesRead: number; eof: boolean }

// A full-resolution PNG can exceed the 4 MiB cap on one reply from a paired host, so it is paged.
export const EMULATOR_CAPTURE_CHUNK_BYTES = 384 * 1024
