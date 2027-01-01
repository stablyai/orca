export const ORCA_EDITOR_SAVE_DIRTY_FILES_EVENT = 'orca:editor-save-dirty-files'
export const ORCA_EDITOR_PREPARE_HOT_EXIT_EVENT = 'orca:editor-prepare-hot-exit'
/** Preload can send these: across its world a CustomEvent arrives without its functions. */
export const ORCA_EDITOR_HAND_OVER_TEXT_EVENT = 'orca:editor-hand-over-text'
export const ORCA_EDITOR_TEXT_HANDED_OVER_EVENT = 'orca:editor-text-handed-over'

export type EditorSaveDirtyFilesDetail = {
  claim: () => void
  resolve: () => void
  reject: (message: string) => void
}

export type EditorPrepareHotExitDetail = EditorSaveDirtyFilesDetail
