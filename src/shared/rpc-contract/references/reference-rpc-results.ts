import type {
  RuntimeReferenceFindResult,
  RuntimeReferenceListResult
} from '../../workspace-attachments/runtime-reference-contracts'

export type ReferenceRpcResults = {
  'reference.find': RuntimeReferenceFindResult
  'reference.list': RuntimeReferenceListResult
}
