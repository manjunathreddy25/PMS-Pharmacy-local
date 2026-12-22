import assert from 'node:assert/strict'
import { test } from 'node:test'
import { returnActionTarget, returnSubmissionNotice, returnCapabilities, canManageReturn, secondCheckPayload } from './returnStockUpdate.js'

test('request approval uses the request ID rather than the return line ID', () => {
  assert.deepEqual(returnActionTarget({ requestId: 17, returnId: 89 }), { id: 17, request: true })
  assert.deepEqual(returnActionTarget({ returnId: 89 }), { id: 89, request: false })
  assert.throws(() => returnActionTarget({}), /missing/)
})

test('pending submissions do not claim stock has increased', () => {
  assert.match(returnSubmissionNotice({ data: { requestId: 17, status: 'Pending' } }), /Stock has not increased yet/)
  assert.match(returnSubmissionNotice({ success: true }), /does not confirm/)
  assert.match(returnSubmissionNotice({ data: { restocked: true } }), /confirmed by the server/)
  assert.throws(() => returnSubmissionNotice({ success: false, message: 'Rejected' }), /Rejected/)
})

test('approval requires an explicit server capability and respects row restrictions', () => {
  assert.equal(canManageReturn(returnCapabilities({}), {}, 'approve'), false)
  const allowed = returnCapabilities({ data: { capabilities: { canApprove: true, canCancel: false } } })
  assert.equal(canManageReturn(allowed, {}, 'approve'), true)
  assert.equal(canManageReturn(allowed, { capabilities: { canApprove: false } }, 'approve'), false)
  assert.equal(canManageReturn(allowed, {}, 'cancel'), false)
  assert.equal(returnCapabilities({ capabilities: { canApprove: 'true' } }).canApprove, false)
  assert.equal(returnCapabilities({ capabilities: { canApprove: false } }, allowed).canApprove, false)
})

test('second approval requires all checks and identifies every pending return line', () => {
  const record = { requestId: 4, status: 'Pending', version: 'v1', items: [{ returnId: 12, medicineId: 8, originalBatchNumber: 'B1', quantity: 2, status: 'Pending' }] }
  const checks = { medicine: true, batch: true, quantity: true, condition: true }
  assert.throws(() => secondCheckPayload(record, { ...checks, batch: false }), /four second-check/)
  assert.throws(() => secondCheckPayload({ ...record, status: 'Approved' }, checks), /pending request/)
  assert.throws(() => secondCheckPayload({ ...record, items: [{ ...record.items[0], originalBatchNumber: '' }] }, checks), /incomplete/)
  assert.deepEqual(secondCheckPayload(record, checks).secondCheck.reviewedReturnIds, [12])
  assert.equal(secondCheckPayload(record, checks).secondCheck.requestVersion, 'v1')
})
