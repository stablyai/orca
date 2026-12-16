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

export type AppMenuSnapshot = {
  /** Identifies the native menu instance; every rebuild gets a new one. */
  readonly generation: number
  readonly items: readonly AppMenuSnapshotItem[]
}

export type AppMenuActivation = {
  /** Rejects selections from a snapshot of a menu that has since been rebuilt. */
  readonly generation: number
  /** Item indexes from the top-level menu down to the activated item. */
  readonly path: readonly number[]
  readonly label: string
  readonly shiftKey: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly metaKey: boolean
}
