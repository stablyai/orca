// A card Chart's shapes in a fixed viewBox, so the desktop (SVG) and the phone (react-native-svg)
// draw the same bar, line and pie charts. Colors are series indexes into --chart-1..5.

import type { OrcaUiComponent } from './orca-ui-catalog'
import { isOrcaUiObject } from './orca-ui-data-model'
import { formatOrcaUiCurrency, formatOrcaUiNumber } from './orca-ui-format'
import {
  resolveOrcaUiString,
  resolveOrcaUiStringList,
  resolveOrcaUiValue,
  type OrcaUiScope
} from './orca-ui-resolve'

export type OrcaUiChartInput = {
  chartType: 'bar' | 'line' | 'pie'
  labels: readonly string[]
  series: readonly { label: string; values: readonly number[] }[]
  stacked: boolean
}

export type OrcaUiChartMark =
  | {
      kind: 'rect'
      x: number
      y: number
      width: number
      height: number
      series: number
      index: number
    }
  | { kind: 'line'; d: string; series: number }
  | { kind: 'dot'; cx: number; cy: number; series: number; index: number }
  | { kind: 'slice'; d: string; series: number; index: number }

export type OrcaUiChartGeometry = {
  width: number
  height: number
  marks: OrcaUiChartMark[]
  /** Value gridlines with their values, left of the plot. Empty for a pie. */
  ticks: { y: number; value: number }[]
  /** Category labels under the plot (a pie lists them in its legend instead). */
  categories: { x: number; label: string }[]
  plot: { left: number; top: number; right: number; bottom: number }
}

export const ORCA_UI_CHART_MAX_POINTS = 60
const WIDTH = 320
const HEIGHT = 180

function niceStep(range: number, count: number): number {
  const raw = range / Math.max(1, count)
  const power = 10 ** Math.floor(Math.log10(raw))
  const unit = raw / power
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power
}

// Values past this draw at it: rounding near the float limits would never reach the top tick.
const MAX_VALUE = 1e15

function axis(values: number[]): { min: number; max: number; ticks: number[] } {
  let low = 0
  let high = 0
  for (const value of values) {
    low = Math.min(low, value)
    high = Math.max(high, value)
  }
  const step = niceStep(high - low || 1, 4)
  const min = Math.floor(low / step) * step
  const max = Math.ceil(high / step) * step || step
  const ticks: number[] = []
  for (let index = 0; index <= 12; index += 1) {
    const tick = min + step * index
    ticks.push(Number(tick.toPrecision(12)))
    if (tick >= max - step / 2) {
      break
    }
  }
  return { min, max, ticks }
}

function arc(cx: number, cy: number, r: number, start: number, end: number): string {
  if (end - start >= Math.PI * 2 - 1e-6) {
    // A full circle as two half arcs; one arc from a point to itself draws nothing.
    return `M ${cx - r} ${cy} A ${r} ${r} 0 1 1 ${cx + r} ${cy} A ${r} ${r} 0 1 1 ${cx - r} ${cy} Z`
  }
  const point = (angle: number) => [cx + r * Math.sin(angle), cy - r * Math.cos(angle)]
  const [x1, y1] = point(start)
  const [x2, y2] = point(end)
  const large = end - start > Math.PI ? 1 : 0
  return `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} Z`
}

export function orcaUiChartGeometry(input: OrcaUiChartInput): OrcaUiChartGeometry {
  const count = Math.min(
    ORCA_UI_CHART_MAX_POINTS,
    input.labels.length || Math.max(0, ...input.series.map((s) => s.values.length))
  )
  const series = input.series
    .slice(0, 5)
    .map((s) =>
      s.values
        .slice(0, count)
        .map((v) => (Number.isFinite(v) ? Math.max(-MAX_VALUE, Math.min(MAX_VALUE, v)) : 0))
    )
  if (input.chartType === 'pie') {
    const values = (series[0] ?? []).map((v) => Math.max(0, v))
    const total = values.reduce((sum, v) => sum + v, 0)
    const marks: OrcaUiChartMark[] = []
    let angle = 0
    values.forEach((value, index) => {
      if (total <= 0 || value <= 0) {
        return
      }
      const next = angle + (value / total) * Math.PI * 2
      marks.push({
        kind: 'slice',
        d: arc(WIDTH / 2, HEIGHT / 2, HEIGHT / 2 - 4, angle, next),
        series: index % 5,
        index
      })
      angle = next
    })
    return {
      width: WIDTH,
      height: HEIGHT,
      marks,
      ticks: [],
      categories: [],
      plot: { left: 0, top: 0, right: WIDTH, bottom: HEIGHT }
    }
  }
  const stacked = input.stacked && input.chartType === 'bar'
  const totals = Array.from({ length: count }, (_, i) =>
    series.reduce((sum, s) => sum + Math.max(0, s[i] ?? 0), 0)
  )
  const scale = axis(stacked ? totals : series.flat())
  const plot = { left: 40, top: 8, right: WIDTH - 8, bottom: HEIGHT - 22 }
  const y = (value: number) =>
    plot.bottom - ((value - scale.min) / (scale.max - scale.min)) * (plot.bottom - plot.top)
  const band = (plot.right - plot.left) / Math.max(1, count)
  const center = (index: number) => plot.left + band * (index + 0.5)
  const marks: OrcaUiChartMark[] = []
  if (input.chartType === 'bar') {
    const inner = band * 0.7
    const width = stacked ? inner : inner / Math.max(1, series.length)
    for (let index = 0; index < count; index += 1) {
      let base = 0
      series.forEach((values, s) => {
        const value = values[index] ?? 0
        const from = stacked ? base : 0
        const to = stacked ? base + Math.max(0, value) : value
        base = to
        const x = center(index) - inner / 2 + (stacked ? 0 : width * s)
        marks.push({
          kind: 'rect',
          x,
          y: Math.min(y(from), y(to)),
          width: Math.max(1, width - 1),
          height: Math.abs(y(to) - y(from)),
          series: s,
          index
        })
      })
    }
  } else {
    series.forEach((values, s) => {
      const points = values.map((value, index) => [center(index), y(value)] as const)
      marks.push({
        kind: 'line',
        d: points.map(([px, py], i) => `${i === 0 ? 'M' : 'L'} ${px} ${py}`).join(' '),
        series: s
      })
      points.forEach(([cx, cy], index) => marks.push({ kind: 'dot', cx, cy, series: s, index }))
    })
  }
  // Every label when they fit, else evenly spaced ones.
  const every = Math.max(1, Math.ceil(count / 8))
  const categories = input.labels
    .slice(0, count)
    .flatMap((label, index) => (index % every === 0 ? [{ x: center(index), label }] : []))
  return {
    width: WIDTH,
    height: HEIGHT,
    marks,
    ticks: scale.ticks.map((value) => ({ y: y(value), value })),
    categories,
    plot
  }
}

/** A Chart component's data, resolved against its card's data model. */
function orcaUiChartInput(component: OrcaUiComponent, scope: OrcaUiScope): OrcaUiChartInput {
  const chartType =
    component.chartType === 'line' || component.chartType === 'pie' ? component.chartType : 'bar'
  const series = (Array.isArray(component.series) ? component.series : []).flatMap((entry) => {
    if (!isOrcaUiObject(entry)) {
      return []
    }
    const values = resolveOrcaUiValue(entry.values, scope)
    return [
      {
        label: entry.label === undefined ? '' : resolveOrcaUiString(entry.label, scope),
        values: Array.isArray(values)
          ? values
              .slice(0, ORCA_UI_CHART_MAX_POINTS)
              .map((v) => (typeof v === 'number' ? v : Number(v)))
          : []
      }
    ]
  })
  // Every drawer (the shapes and the screen-reader table) works from these capped lists.
  return {
    chartType,
    labels: resolveOrcaUiStringList(component.labels, scope).slice(0, ORCA_UI_CHART_MAX_POINTS),
    series: series.slice(0, 5).map((entry) => ({
      ...entry,
      values: entry.values.slice(0, ORCA_UI_CHART_MAX_POINTS)
    })),
    stacked: component.stacked === true
  }
}

/** How a Chart writes its values: plain, as a percent, or as money. */
function orcaUiChartValueText(component: OrcaUiComponent, value: number): string {
  if (component.valueFormat === 'percent') {
    return `${formatOrcaUiNumber(value, null, true)}%`
  }
  if (component.valueFormat === 'currency' && typeof component.currency === 'string') {
    return formatOrcaUiCurrency(value, component.currency, null, true)
  }
  return formatOrcaUiNumber(value, null, true)
}

/** A Chart ready to draw: its shapes, legend, tooltips, and the values table screen readers get. */
export function orcaUiChartView(component: OrcaUiComponent, scope: OrcaUiScope) {
  const input = orcaUiChartInput(component, scope)
  const pie = input.chartType === 'pie'
  const value = (n: number): string => orcaUiChartValueText(component, n)
  const columns = input.series.slice(0, pie ? 1 : 5)
  return {
    geometry: orcaUiChartGeometry(input),
    title: resolveOrcaUiString(component.title, scope),
    pie,
    value,
    legend: pie
      ? input.labels.map((label, index) => ({ label, series: index % 5 }))
      : input.series.map((series, index) => ({ label: series.label, series: index })),
    columns: columns.map((series) => series.label),
    rows: input.labels.map((label, row) => ({
      label,
      values: columns.map((series) => value(series.values[row] ?? 0))
    })),
    tip: (series: number, index: number): string => {
      const named = pie ? '' : input.series[series]?.label
      const shown = value(input.series[pie ? 0 : series]?.values[index] ?? 0)
      return `${input.labels[index] ?? ''}${named ? ` · ${named}` : ''}: ${shown}`
    }
  }
}
