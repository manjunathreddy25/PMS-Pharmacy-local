import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildActivePrescriptionQueue, queueReceivedLabel, isUrgentQueueRow } from './prescriptionQueueModel.js'

test('completed prescriptions and submitted drafts cannot inflate the active queue', () => {
  const queue = buildActivePrescriptionQueue({ pendingRows: [{ prescriptionId: 1, status: 'Pending' }, { prescriptionId: 2, status: 'Pending' }], prescriptionRows: [{ prescriptionId: 1, status: 'Dispensed' }], draftRows: [{ id: 8, status: 'Submitted', submittedPrescriptionId: 2 }, { id: 9, status: 'Draft', patientName: 'Real patient' }], dispensingRows: [{ id: 999, status: 'Dispensed' }] })
  assert.deepEqual(queue.map(row => row.displayId).sort(), ['2', 'Draft #9'])
})
test('no invented patient, urgency, pending status or received timestamp', () => {
  const queue = buildActivePrescriptionQueue({ prescriptionRows: [{ id: 3 }], pendingRows: [{ id: 4, prescriptionDate: '2026-12-18' }] })
  assert.equal(queue.length, 1)
  assert.equal(queue[0].patientName, '—')
  assert.equal(queueReceivedLabel(queue[0].receivedAt), 'Not supplied')
  assert.equal(isUrgentQueueRow({ isUrgent: 'false' }), false)
  assert.equal(queueReceivedLabel('2026-12-18'), 'Not supplied')
  assert.match(queueReceivedLabel('2026-12-18T08:00:00Z'), /01:30 pm/i)
})
