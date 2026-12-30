/** Desktop RPC: how many files with unsaved text removing a saved server would discard. */
export const SERVER_UNSAVED_FILES_METHOD = 'runtimeEnvironment.unsavedFiles'

export type ServerUnsavedFilesResult = { count: number }
