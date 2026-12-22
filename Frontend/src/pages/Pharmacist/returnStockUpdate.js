export function returnActionTarget(row) {
  const requestId = row?.requestId ?? row?.RequestId
  const lineId = row?.returnId ?? row?.id ?? row?._id
  const id = requestId ?? lineId
  if (!Number.isInteger(Number(id)) || Number(id) <= 0) throw new Error('Return ID is missing. Refresh Return History before continuing.')
  return { id: Number(id), request: requestId != null }
}

export function returnSubmissionNotice(response) {
  const body = response?.data ?? response ?? {}
  if (response?.success === false || body.success === false) throw new Error(response.message || body.message || 'The return was not recorded.')
  if (String(body.status || '').toLowerCase() === 'pending') {
    return 'Return saved and awaiting approval. Stock has not increased yet. Open Return History and approve the inspected return to restock eligible medicines.'
  }
  if (body.restocked === true) return 'Return recorded and restocking confirmed by the server. Refresh Medicines to see the latest stock.'
  return 'Return recorded. Check Return History for its approval and restocking status; submitting a return alone does not confirm that stock increased.'
}

export function returnCapabilities(response, previous = { canApprove: false, canCancel: false }) {
  const root = response?.data ?? response ?? {}
  const source = root.capabilities ?? response?.capabilities
  if (!source || typeof source !== 'object') return previous
  return {
    canApprove: typeof source.canApprove === 'boolean' ? source.canApprove : previous.canApprove,
    canCancel: typeof source.canCancel === 'boolean' ? source.canCancel : previous.canCancel,
  }
}

export function canManageReturn(capabilities, row, action) {
  const key = action === 'approve' ? 'canApprove' : 'canCancel'
  return capabilities[key] === true && row?.capabilities?.[key] !== false
}

export function secondCheckPayload(record, checks) {
  if (!['medicine', 'batch', 'quantity', 'condition'].every(key => checks?.[key] === true)) throw new Error('Complete all four second-check confirmations.')
  if (!record?.requestId || String(record.status).toLowerCase() !== 'pending' || !record.items?.length) throw new Error('A pending request with medicine details is required.')
  if (record.items.some(item => !item.returnId || !item.medicineId || !String(item.originalBatchNumber || '').trim() || !Number.isInteger(Number(item.quantity)) || Number(item.quantity) <= 0 || String(item.status).toLowerCase() !== 'pending')) throw new Error('Some return details are incomplete or no longer pending. Refresh the request before approval.')
  return { restock: true, secondCheck: { confirmed: true, checks: { medicine: true, batch: true, quantity: true, condition: true }, reviewedReturnIds: record.items.map(item => item.returnId), requestVersion: record.version ?? null } }
}
