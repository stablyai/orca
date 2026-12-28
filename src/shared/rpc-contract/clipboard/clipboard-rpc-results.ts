/** Where the host saved the pasted image. */
type SavedImagePath = string

export type ClipboardRpcResults = {
  'clipboard.commitImageUpload': SavedImagePath
  'clipboard.saveImageAsTempFile': SavedImagePath
  'clipboard.startImageUpload': { uploadId: string }
}
