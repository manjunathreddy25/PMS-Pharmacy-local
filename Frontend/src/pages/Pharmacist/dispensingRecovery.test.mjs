import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ensureDispensed } from './dispensingRecovery.js'

const pending = { data: { status: 'Pending', medicines: [{ id: 7, quantity: 4, dispensedQuantity: 1 }] } }
const done = { data: { status: 'Dispensed', medicines: [] } }

test('refreshes remaining quantity and reconciles a server error without repeating the write', async () => {
  let reads = 0
  let writes = 0
  const result = await ensureDispensed({ prescriptionId: 12, read: async () => ++reads === 1 ? pending : done,
    dispense: async payload => { writes++; assert.deepEqual(payload.medicines, [{ prescriptionItemId: 7, quantity: 3 }]); throw new Error('Stock changed while this prescription was being dispensed.') } })
  assert.equal(writes, 1)
  assert.equal(result.recovered, true)
})

test('an unresolved conflict remains an error and does not blindly retry a write', async () => {
  let writes = 0
  await assert.rejects(ensureDispensed({ prescriptionId: 12, read: async () => pending,
    dispense: async () => { writes++; throw new Error('Stock changed while this prescription was being dispensed.') } }), /stock update conflict/)
  assert.equal(writes, 1)
})

test('already dispensed prescriptions are not dispensed again', async () => {
  await ensureDispensed({ prescriptionId: 12, read: async () => done, dispense: async () => assert.fail('Duplicate write') })
})

test('empty medicine lists and success acknowledgements are insufficient confirmation', async () => {
  await assert.rejects(ensureDispensed({ prescriptionId: 12, read: async () => ({ status: 'Pending' }), dispense: async () => assert.fail('Invalid write') }), /No bill was requested/)
  await assert.rejects(ensureDispensed({ prescriptionId: 12, read: async () => pending, dispense: async () => ({ success: true }) }), /not confirmed full dispensing/)
})

test('unknown results stop billing until a fresh status read works', async () => {
  let reads = 0
  await assert.rejects(ensureDispensed({ prescriptionId: 12, read: async () => { if (++reads === 1) return pending; throw new Error('Offline') }, dispense: async () => ({ success: true }) }), /Unable to confirm/)
})
