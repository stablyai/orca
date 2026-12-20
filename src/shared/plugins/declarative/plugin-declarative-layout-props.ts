import { z } from 'zod'
import {
  callback,
  component,
  editAck,
  flag,
  gap,
  icon,
  label,
  requiredLabel
} from './plugin-declarative-prop-schemas'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Layout components added in catalog 2 (Orca 1.4.247). */

const tabsProps = lazyZodSchema(() =>
  z
    .object({
      label: requiredLabel,
      value: label.optional(),
      defaultValue: label.optional(),
      onChange: callback,
      ...editAck
    })
    .strict()
)
const tabProps = lazyZodSchema(() =>
  z
    .object({
      value: requiredLabel,
      label: requiredLabel,
      icon: icon.optional(),
      disabled: flag,
      /** Shown as a badge beside the label; hidden at zero. */
      count: z.number().int().min(0).optional()
    })
    .strict()
)
const collapsibleProps = lazyZodSchema(() =>
  z
    .object({
      title: requiredLabel,
      description: label.optional(),
      open: flag,
      defaultOpen: flag,
      disabled: flag,
      onChange: callback,
      ...editAck
    })
    .strict()
)
const toolbarProps = lazyZodSchema(() => z.object({ label: requiredLabel, gap }).strict())
const gridProps = lazyZodSchema(() =>
  z
    .object({
      /** Fixed column count; ignored when `minItemWidth` is set. */
      columns: z.number().int().min(1).max(6).optional(),
      /** As many columns as fit, each at least this wide. */
      minItemWidth: z.enum(['xs', 'sm', 'md', 'lg']).optional(),
      gap
    })
    .strict()
)

export const PLUGIN_DECLARATIVE_LAYOUT_CATALOG = {
  Tabs: component(tabsProps, 'tabs'),
  Tab: component(tabProps, 'any'),
  Collapsible: component(collapsibleProps, 'any'),
  Toolbar: component(toolbarProps, 'any'),
  Grid: component(gridProps, 'any')
} as const
