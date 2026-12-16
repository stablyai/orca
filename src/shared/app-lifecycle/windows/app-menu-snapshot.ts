/** Serializable copy of the native application menu, rendered by the themed titlebar "⋯" menu. */
export type AppMenuSnapshotItem =
  | { readonly type: 'separator' }
  | {
      readonly type: 'normal' | 'checkbox' | 'radio' | 'submenu'
      readonly label: string
      readonly enabled: boolean
      readonly checked: boolean
      readonly accelerator: string | null
      readonly submenu?: readonly AppMenuSnapshotItem[]
    }

export type AppMenuActivation = {
  /** Item indexes from the top-level menu down to the activated item. */
  readonly path: readonly number[]
  /** Guards against the menu being rebuilt between snapshot and activation. */
  readonly label: string
  readonly shiftKey: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
}
