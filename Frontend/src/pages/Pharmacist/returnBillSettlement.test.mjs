import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertReturnBillSettled } from './returnBillSettlement.js'

test('unpaid, partially paid and unknown bills cannot be returned or restocked', () => {
  for (const paymentStatus of ['Pending', 'Unpaid', 'PartiallyPaid', 'Cancelled', 'Refunded', 'Processing', '']) {
    assert.throws(() => assertReturnBillSettled({ paymentStatus }), /not fully settled/)
  }
  assert.throws(() => assertReturnBillSettled({}), /could not be verified/)
})
test('paid status cannot override an outstanding balance or incomplete payment', () => {
  assert.throws(() => assertReturnBillSettled({ paymentStatus: 'Paid', balanceDue: 1 }), /outstanding/)
  assert.throws(() => assertReturnBillSettled({ paymentStatus: 'Paid', grandTotal: 89.52, paidAmount: 20 }), /Full bill payment/)
  assert.throws(() => assertReturnBillSettled({ status: 'Paid', paymentStatus: 'Pending' }), /not fully settled/)
  assert.throws(() => assertReturnBillSettled({ status: 'Pending' }, { paymentStatus: 'Paid' }), /not fully settled/)
})
test('authoritative paid bill details permit a return after settlement', () => {
  assert.equal(assertReturnBillSettled({ data: { bill: { paymentStatus: 'Paid', grandTotal: 89.52, paidAmount: 89.52, balanceDue: 0 } } }).paymentStatus, 'Paid')
  assert.equal(assertReturnBillSettled(null, { data: { paymentStatus: 'Paid' } }).paymentStatus, 'Paid')
})
