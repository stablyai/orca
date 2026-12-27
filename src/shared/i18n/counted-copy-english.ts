// English rendering of shared copy tables whose counted phrases carry one/other forms.

/** A counted phrase; translated surfaces pick the reader's CLDR form from `count`. */
export type CountedCopy = { readonly one: string; readonly other: string }

/** `{{value0}}` is a phrase already said or a number; `{{count}}` selects and fills the plural form. */
export type CopyValues = { value0?: string | number; count?: number }
