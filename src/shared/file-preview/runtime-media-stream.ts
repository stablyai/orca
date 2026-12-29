/** Path of an opened audio or video stream on the runtime's HTTP server, before any proxy prefix. */
export const RUNTIME_MEDIA_STREAM_PATH = '/media-stream/'

export type RuntimeMediaStreamGrant = { token: string; mimeType: string; size: number }
