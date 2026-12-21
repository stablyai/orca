export type DispatchInspection = {
  dispatch: { id: string; task_id: string; status: string } | null
  taskStatus?: string
  next?: string
}

export function formatDispatchInspection(value: DispatchInspection): string {
  if (!value.dispatch) {
    return 'No dispatch context found.'
  }
  const dispatch = `${value.dispatch.id} task=${value.dispatch.task_id} [${value.dispatch.status}]`
  const taskStatus = value.taskStatus ? ` taskStatus=${value.taskStatus}` : ''
  return value.next ? `${dispatch}${taskStatus}\nNext: ${value.next}` : dispatch + taskStatus
}
