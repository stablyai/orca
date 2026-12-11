import type { PipelineDefinition, PipelineValidation } from './pipeline-schema'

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
  return {
    warnings: catalog.warnings,
    pipelines: catalog.pipelines.map((entry) => ({
      ...entry,
      validation: entry.validation.valid
        ? {
            valid: true,
            pipeline: { id: entry.validation.pipeline.id, name: entry.validation.pipeline.name },
            hash: entry.validation.hash,
            diagnostics: []
          }
        : entry.validation
    }))
  }
}
