import { pairedRequestFileBudget } from '../remote-runtime/paired-request-budget'

// A file rides in one request as base64, beside its name and folder.
export const DRIVE_UPLOAD_MAX_BYTES = pairedRequestFileBudget(4 * 1024)
export const DRIVE_UPLOAD_LIMIT = `Orca can upload up to ${DRIVE_UPLOAD_MAX_BYTES} bytes per file to Drive.`
export const DRIVE_UPLOAD_ALTERNATIVE =
  'Upload larger files directly to the destination folder in Google Drive with the same account. For --convert, convert the upload to Docs, Sheets or Slides and use the converted file’s Drive link. If you are a bot, ask your owner to do this and send you the link.'
