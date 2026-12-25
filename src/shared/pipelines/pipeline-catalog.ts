import type { PipelineDefinition, PipelineValidation } from './pipeline-schema'
import { boundPipelineDiagnostics } from './pipeline-diagnostics'

export type PipelineEntry = {
  id: string | null
  source: 'repository' | 'personal'
  location: string
  validation: PipelineValidation
}

export type PipelineCatalog = {
  pipelines: PipelineEntry[]
  warnings: string[]
}

export type PipelineSummaryValidation =
  | {
      valid: true
      pipeline: Pick<PipelineDefinition, 'id' | 'name'>
      hash: string
      diagnostics: []
    }
  | Extract<PipelineValidation, { valid: false }>

export type PipelineListCatalog = {
  pipelines: (Omit<PipelineEntry, 'validation'> & { validation: PipelineSummaryValidation })[]
  warnings: string[]
}

export function summarizePipelineCatalog(catalog: PipelineCatalog): PipelineListCatalog {
  let remaining = 512
  return {
    warnings: catalog.warnings,
    pipelines: catalog.pipelines.map((entry, index) => {
      const diagnostics = entry.validation.valid
        ? []
        : boundPipelineDiagnostics(
            entry.validation.diagnostics,
            Math.max(1, Math.min(32, remaining - (catalog.pipelines.length - index - 1)))
          )
      remaining -= diagnostics.length
      return {
        ...entry,
        validation: entry.validation.valid
          ? {
              valid: true,
              pipeline: { id: entry.validation.pipeline.id, name: entry.validation.pipeline.name },
              hash: entry.validation.hash,
              diagnostics: []
            }
          : { valid: false, diagnostics }
      }
    })
  }
}
