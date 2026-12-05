// The components a card can use: A2UI v1.0's basic catalog plus Orca's Chart, Metric, KeyValue and
// Table, each as a strict zod schema mirroring the spec's JSON Schema.

import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ORCA_UI_ICON_NAMES } from './orca-ui-icon-names'
import {
  Action,
  ChildList,
  ComponentId,
  DataBinding,
  DynamicBoolean,
  DynamicNumber,
  DynamicString,
  DynamicStringList,
  DynamicValue,
  FunctionCall,
  UAX31_KEY,
  orcaUiFunctionReturns
} from './orca-ui-dynamic'

export const A2UI_BASIC_CATALOG_ID =
  'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json'
/** Orca's catalog: every basic component plus Orca's own. Also the default when a surface names none. */
export const ORCA_UI_CATALOG_ID = 'https://orca.dev/a2ui/v1/catalog.json'

const Extensions = lazyZodSchema(() =>
  z
    .record(z.string(), z.unknown())
    .refine((value) => Object.keys(value).every((key) => UAX31_KEY.test(key)), {
      message: 'Extension keys must be Unicode identifiers'
    })
)
export const OrcaUiMetadata = lazyZodSchema(() =>
  z.strictObject({ extensions: Extensions.optional() })
)

const commonShape = () => ({
  id: ComponentId,
  '@catalogId': z.string().optional(),
  '@accessibility': z
    .strictObject({
      label: DynamicString.optional(),
      description: DynamicString.optional(),
      live: z.enum(['off', 'polite', 'assertive']).optional(),
      hidden: DynamicBoolean.optional()
    })
    .optional(),
  '@metadata': OrcaUiMetadata.optional(),
  weight: z.number().optional()
})
const checkableShape = () => ({
  '@checks': z
    .array(
      z.strictObject({
        condition: z.union([
          DataBinding,
          FunctionCall.refine((call) => {
            const returns = orcaUiFunctionReturns(call['@call'])
            return returns === 'boolean' || returns === 'validationResult'
          }, 'A check condition must return a boolean or a validation result')
        ]),
        message: z.string().optional()
      })
    )
    .optional()
})

function component<T extends z.ZodRawShape>(name: string, shape: () => T) {
  return lazyZodSchema(() =>
    z.strictObject({ ...commonShape(), component: z.literal(name), ...shape() })
  )
}

const justify = lazyZodSchema(() =>
  z.enum(['start', 'center', 'end', 'spaceBetween', 'spaceAround', 'spaceEvenly', 'stretch'])
)
const align = lazyZodSchema(() => z.enum(['start', 'center', 'end', 'stretch']))
const dateTimeBound = lazyZodSchema(() =>
  z.union([
    z
      .string()
      .refine(
        (value) =>
          value === '' || !Number.isNaN(Date.parse(value)) || /^\d{2}:\d{2}(:\d{2})?$/.test(value),
        'Must be an ISO 8601 date or time'
      ),
    DataBinding,
    FunctionCall
  ])
)

const BASIC_COMPONENTS = {
  Text: component('Text', () => ({
    text: DynamicString,
    variant: z.enum(['caption', 'body']).optional()
  })),
  Image: component('Image', () => ({
    url: DynamicString,
    description: DynamicString.optional(),
    fit: z.enum(['contain', 'cover', 'fill', 'none', 'scaleDown']).optional(),
    variant: z
      .enum(['icon', 'avatar', 'smallFeature', 'mediumFeature', 'largeFeature', 'header'])
      .optional()
  })),
  Icon: component('Icon', () => ({
    name: z.union([
      z.enum(ORCA_UI_ICON_NAMES),
      z.strictObject({ svgPath: DynamicString }),
      DataBinding
    ])
  })),
  Video: component('Video', () => ({ url: DynamicString, posterUrl: DynamicString.optional() })),
  AudioPlayer: component('AudioPlayer', () => ({
    url: DynamicString,
    description: DynamicString.optional()
  })),
  Row: component('Row', () => ({
    children: ChildList,
    justify: justify.optional(),
    align: align.optional()
  })),
  Column: component('Column', () => ({
    children: ChildList,
    justify: justify.optional(),
    align: align.optional()
  })),
  List: component('List', () => ({
    children: ChildList,
    direction: z.enum(['vertical', 'horizontal']).optional(),
    align: align.optional()
  })),
  Card: component('Card', () => ({ child: ComponentId })),
  Tabs: component('Tabs', () => ({
    tabs: z.array(z.strictObject({ title: DynamicString, child: ComponentId })).min(1)
  })),
  Modal: component('Modal', () => ({ trigger: ComponentId, content: ComponentId })),
  Divider: component('Divider', () => ({ axis: z.enum(['horizontal', 'vertical']).optional() })),
  Button: component('Button', () => ({
    ...checkableShape(),
    child: ComponentId,
    variant: z.enum(['default', 'primary', 'borderless']).optional(),
    action: Action
  })),
  TextField: component('TextField', () => ({
    ...checkableShape(),
    label: DynamicString,
    value: DynamicString,
    placeholder: DynamicString.optional(),
    variant: z.enum(['longText', 'number', 'shortText', 'obscured']).optional()
  })),
  CheckBox: component('CheckBox', () => ({
    ...checkableShape(),
    label: DynamicString,
    value: DynamicBoolean
  })),
  ChoicePicker: component('ChoicePicker', () => ({
    ...checkableShape(),
    label: DynamicString.optional(),
    variant: z.enum(['multipleSelection', 'mutuallyExclusive']).optional(),
    options: z.array(z.strictObject({ label: DynamicString, value: z.string() })),
    value: DynamicStringList,
    displayStyle: z.enum(['checkbox', 'chips']).optional(),
    filterable: z.boolean().optional()
  })),
  Slider: component('Slider', () => ({
    ...checkableShape(),
    label: DynamicString.optional(),
    min: z.number().optional(),
    max: z.number(),
    value: DynamicNumber,
    steps: z.number().int().min(1).optional()
  })),
  DateTimeInput: component('DateTimeInput', () => ({
    ...checkableShape(),
    value: DynamicString,
    enableDate: z.boolean().optional(),
    enableTime: z.boolean().optional(),
    min: dateTimeBound.optional(),
    max: dateTimeBound.optional(),
    label: DynamicString.optional()
  }))
}

const chartSeries = lazyZodSchema(() =>
  z.strictObject({
    label: DynamicString.optional(),
    values: z.union([z.array(z.number()), DataBinding])
  })
)
const ORCA_COMPONENTS = {
  Chart: component('Chart', () => ({
    chartType: z.enum(['bar', 'line', 'pie']),
    title: DynamicString.optional(),
    labels: DynamicStringList,
    series: z.array(chartSeries).min(1).max(5),
    stacked: z.boolean().optional(),
    valueFormat: z.enum(['number', 'percent', 'currency']).optional(),
    currency: z.string().optional()
  })),
  Metric: component('Metric', () => ({
    label: DynamicString,
    value: z.union([DynamicString, DynamicNumber]),
    delta: DynamicString.optional(),
    trend: z.enum(['up', 'down', 'flat']).optional(),
    caption: DynamicString.optional()
  })),
  KeyValue: component('KeyValue', () => ({
    items: z.union([
      z.array(z.strictObject({ label: DynamicString, value: DynamicValue })),
      DataBinding
    ])
  })),
  Table: component('Table', () => ({
    columns: z
      .array(
        z.strictObject({
          key: z.string(),
          label: DynamicString,
          align: z.enum(['start', 'end']).optional()
        })
      )
      .min(1),
    rows: z.union([z.array(z.record(z.string(), z.unknown())), DataBinding]),
    caption: DynamicString.optional()
  }))
}

export type OrcaUiComponentName = keyof typeof BASIC_COMPONENTS | keyof typeof ORCA_COMPONENTS
const BASIC_COMPONENT_SCHEMAS: Record<string, z.ZodType> = BASIC_COMPONENTS
const ALL_COMPONENTS: Record<string, z.ZodType> = { ...BASIC_COMPONENTS, ...ORCA_COMPONENTS }

/** Basic components Orca's chat can't draw: no network media, no overlays. */
export const ORCA_UI_UNSUPPORTED_COMPONENTS: ReadonlySet<string> = new Set([
  'Video',
  'AudioPlayer',
  'Modal'
])

/** The catalog a component name belongs to under a surface's catalog id, or null when it has none. */
export function orcaUiComponentSchema(name: string, catalogId: string): z.ZodType | null {
  if (catalogId === A2UI_BASIC_CATALOG_ID) {
    return Object.hasOwn(BASIC_COMPONENT_SCHEMAS, name) ? BASIC_COMPONENT_SCHEMAS[name] : null
  }
  return catalogId === ORCA_UI_CATALOG_ID && Object.hasOwn(ALL_COMPONENTS, name)
    ? ALL_COMPONENTS[name]
    : null
}

export function isOrcaUiCatalogId(catalogId: string): boolean {
  return catalogId === ORCA_UI_CATALOG_ID || catalogId === A2UI_BASIC_CATALOG_ID
}

/** Child references a component's own fields hold (not template items, which repeat). */
export function orcaUiChildIds(component: Record<string, unknown>): string[] {
  const ids: string[] = []
  const add = (value: unknown): void => {
    if (typeof value === 'string') {
      ids.push(value)
    }
  }
  add(component.child)
  add(component.trigger)
  add(component.content)
  const { children, tabs } = component
  if (Array.isArray(children)) {
    children.forEach(add)
  } else if (children && typeof children === 'object' && 'componentId' in children) {
    add(children.componentId)
  }
  if (Array.isArray(tabs)) {
    const tabList: unknown[] = tabs
    for (const tab of tabList) {
      if (tab && typeof tab === 'object' && 'child' in tab) {
        add(tab.child)
      }
    }
  }
  return ids
}
