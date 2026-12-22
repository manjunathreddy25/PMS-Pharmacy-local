import { parsePrescriptionDispensePlan } from './prescriptionModel.js'

export function isStockConflict(error) {
  return error?.data?.code === 'STOCK_CONCURRENCY_CONFLICT'
    || /stock changed while|inventory is being updated/i.test(error?.message || '')
}

// Never repeat a write automatically: the old server has no idempotency
// contract. A fresh authoritative read can reconcile a lost/error response.
export async function ensureDispensed({ prescriptionId, read, dispense }) {
  const initial = parsePrescriptionDispensePlan(await read())
  if (initial.isAlreadyDispensed) return { recovered: false }
  if (!initial.itemsToDispense.length) {
    throw new Error('The server did not return medicine items that can be dispensed. Refresh the prescription before continuing. No bill was requested.')
  }
  let writeError
  try {
    const result = await dispense({ prescriptionId, medicines: initial.itemsToDispense })
    if (result?.success === false || result?.Success === false) {
      throw new Error(result.message || result.Message || 'Dispensing was rejected by the server.')
    }
  } catch (error) { writeError = error }

  let confirmed
  try { confirmed = parsePrescriptionDispensePlan(await read()) }
  catch {
    throw new Error('Unable to confirm the dispensing result. Your prescription is saved. Retry to check its status before billing; do not create another prescription.')
  }
  if (confirmed.isAlreadyDispensed) return { recovered: Boolean(writeError) }
  if (isStockConflict(writeError)) {
    throw new Error(`The server could not complete dispensing for prescription #${prescriptionId}. This is a stock update conflict, not proof of insufficient stock. Your prescription is saved. Retry Proceed to Payment to check its latest status and dispense only the remaining quantity. If it repeats, the server needs the stock concurrency fix.`)
  }
  if (writeError) throw writeError
  throw new Error('The server has not confirmed full dispensing. Your prescription is saved. Retry to check remaining medicines. Billing has not been requested.')
}
