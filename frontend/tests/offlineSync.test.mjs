import assert from 'node:assert/strict'
import test from 'node:test'
import {
  dashboardRequest,
  readReceiptQueue,
  removeReceiptQueueEntry,
  saveReceiptQueue,
  syncQueuedReceipts,
  upsertReceiptQueueEntry,
} from '../src/dashboardApi.js'

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    dump() {
      return Object.fromEntries(store.entries())
    },
  }
}

function makeQueueEntry(clientId, overrides = {}) {
  return {
    payload: {
      clientId,
      customerId: '1',
      status: 'ready',
      createdAt: '2026-12-07T08:00:00.000Z',
      items: [{ key: '1', quantity: 2, price: 58000 }],
      ...overrides.payload,
    },
    receipt: {
      number: 'Lokal-' + clientId.slice(0, 8),
      date: '2026-12-07',
      time: '08.00',
      customer: { id: '1', name: 'Toko Uji', area: 'Bontang' },
      total: 116000,
      status: 'ready',
      pending: true,
      local: true,
      failed: false,
      ...overrides.receipt,
    },
  }
}

test('offline queue persists across browser reopen and keeps clientId consistent', () => {
  const storage = createMemoryStorage()
  const entry = makeQueueEntry('11111111-1111-4111-8111-111111111111')

  const initial = upsertReceiptQueueEntry(readReceiptQueue(storage), entry)
  saveReceiptQueue(initial, storage)

  // Simulasikan tutup & buka kembali browser dengan storage yang sama
  const reopenedQueue = readReceiptQueue(storage)
  assert.equal(reopenedQueue.length, 1)
  assert.equal(reopenedQueue[0].payload.clientId, entry.payload.clientId)
  assert.equal(reopenedQueue[0].receipt.pending, true)
  assert.equal(reopenedQueue[0].receipt.failed, false)

  // Pembaruan entry dengan clientId sama tidak menduplikasi antrean
  const updated = upsertReceiptQueueEntry(reopenedQueue, makeQueueEntry(entry.payload.clientId, {
    receipt: { total: 120000 },
  }))
  saveReceiptQueue(updated, storage)
  assert.equal(readReceiptQueue(storage).length, 1)
  assert.equal(readReceiptQueue(storage)[0].receipt.total, 120000)
})

test('server or network failure preserves pending queue without losing entries', async () => {
  const storage = createMemoryStorage()
  const entryA = makeQueueEntry('22222222-2222-4222-8222-222222222222')
  const entryB = makeQueueEntry('33333333-3333-4333-8333-333333333333')
  saveReceiptQueue([entryA, entryB], storage)

  const calls = []
  const result = await syncQueuedReceipts({
    readQueue: () => readReceiptQueue(storage),
    writeQueue: (entries) => saveReceiptQueue(entries, storage),
    lock: { activePromise: null },
    sendReceipt: async (payload) => {
      calls.push(payload.clientId)
      if (payload.clientId === entryB.payload.clientId) {
        throw Object.assign(new Error('Server tidak dapat dijangkau.'), { offline: true })
      }
      return { number: 'NT-000000000001' }
    },
  })

  assert.deepEqual(calls, [entryA.payload.clientId, entryB.payload.clientId])
  assert.equal(result.syncedCount, 1)
  assert.equal(result.pendingCount, 1)
  assert.equal(result.failedCount, 0)
  assert.equal(result.stoppedOffline, true)

  // Entry A yang sudah sukses dihapus; Entry B tetap pending di storage
  const persisted = readReceiptQueue(storage)
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].payload.clientId, entryB.payload.clientId)
  assert.equal(persisted[0].receipt.failed, false)
  assert.equal(persisted[0].receipt.pending, true)
})

test('expired login session stops sync and keeps receipts pending instead of failed', async () => {
  const storage = createMemoryStorage()
  const entry = makeQueueEntry('44444444-4444-4444-8444-444444444444')
  saveReceiptQueue([entry], storage)

  const result = await syncQueuedReceipts({
    readQueue: () => readReceiptQueue(storage),
    writeQueue: (entries) => saveReceiptQueue(entries, storage),
    lock: { activePromise: null },
    sendReceipt: async () => {
      throw Object.assign(new Error('Sesi berakhir. Masuk lagi untuk melanjutkan.'), { status: 401, offline: false })
    },
  })

  assert.equal(result.stoppedOffline, true)
  assert.equal(result.failedCount, 0)
  const [persisted] = readReceiptQueue(storage)
  assert.equal(persisted.receipt.failed, false, 'auto-sync must retry it after signing in again')
  assert.equal(persisted.receipt.pending, true)
})

test('business conflict marks entry failed while auto-sync skips failed and manual sync retries', async () => {
  const storage = createMemoryStorage()
  const entryFailed = makeQueueEntry('44444444-4444-4444-8444-444444444444')
  const entryPending = makeQueueEntry('55555555-5555-4555-8555-555555555555')
  saveReceiptQueue([entryFailed, entryPending], storage)

  const lock = { activePromise: null }
  const firstRun = await syncQueuedReceipts({
    readQueue: () => readReceiptQueue(storage),
    writeQueue: (entries) => saveReceiptQueue(entries, storage),
    lock,
    sendReceipt: async (payload) => {
      if (payload.clientId === entryFailed.payload.clientId) {
        throw Object.assign(new Error('Stok Telur tidak mencukupi.'), { status: 409, offline: false })
      }
      return { number: 'NT-000000000002' }
    },
  })

  assert.equal(firstRun.syncedCount, 1)
  assert.equal(firstRun.failedCount, 1)
  assert.equal(firstRun.pendingCount, 0)
  assert.equal(readReceiptQueue(storage)[0].receipt.failed, true)
  assert.equal(readReceiptQueue(storage)[0].receipt.syncError, 'Stok Telur tidak mencukupi.')

  // Auto-sync (includeFailed: false) tidak mengirim ulang item yang butuh peninjauan manual
  let autoSyncCalls = 0
  const autoRun = await syncQueuedReceipts({
    readQueue: () => readReceiptQueue(storage),
    writeQueue: (entries) => saveReceiptQueue(entries, storage),
    includeFailed: false,
    lock,
    sendReceipt: async () => {
      autoSyncCalls += 1
      return { number: 'NT-000000000003' }
    },
  })
  assert.equal(autoSyncCalls, 0)
  assert.equal(autoRun.totalAttempted, 0)

  // Manual sync (includeFailed: true) berhasil setelah stok diperbaiki dan mengosongkan antrean
  const manualRun = await syncQueuedReceipts({
    readQueue: () => readReceiptQueue(storage),
    writeQueue: (entries) => saveReceiptQueue(entries, storage),
    includeFailed: true,
    lock,
    sendReceipt: async () => ({ number: 'NT-000000000003' }),
  })
  assert.equal(manualRun.syncedCount, 1)
  assert.equal(manualRun.failedCount, 0)
  assert.equal(readReceiptQueue(storage).length, 0)
})

test('concurrent sync invocations share single-flight lock and never resend synced entries', async () => {
  const storage = createMemoryStorage()
  const entry = makeQueueEntry('66666666-6666-4666-8666-666666666666')
  saveReceiptQueue([entry], storage)

  const lock = { activePromise: null }
  let sendCount = 0
  const sendReceipt = async () => {
    sendCount += 1
    await new Promise((resolve) => setTimeout(resolve, 25))
    return { number: 'NT-000000000004' }
  }

  const [resA, resB] = await Promise.all([
    syncQueuedReceipts({
      readQueue: () => readReceiptQueue(storage),
      writeQueue: (entries) => saveReceiptQueue(entries, storage),
      lock,
      sendReceipt,
    }),
    syncQueuedReceipts({
      readQueue: () => readReceiptQueue(storage),
      writeQueue: (entries) => saveReceiptQueue(entries, storage),
      lock,
      sendReceipt,
    }),
  ])

  assert.equal(sendCount, 1)
  assert.equal(resA.syncedCount, 1)
  assert.equal(resB.syncedCount, 1)
  assert.equal(readReceiptQueue(storage).length, 0)

  // Pemanggilan sinkronisasi ulang setelah berhasil tidak mengirim apa pun
  await syncQueuedReceipts({
    readQueue: () => readReceiptQueue(storage),
    writeQueue: (entries) => saveReceiptQueue(entries, storage),
    lock,
    sendReceipt,
  })
  assert.equal(sendCount, 1)
})

test('dashboardRequest marks HTTP 5xx and timeout errors as offline-recoverable', async () => {
  const originalFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ success: false, message: 'Server error' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    })
    await assert.rejects(
      () => dashboardRequest('/receipts', 'POST', {}),
      (error) => error.offline === true && error.status === 503,
    )

    globalThis.fetch = async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError')
    }
    await assert.rejects(
      () => dashboardRequest('/receipts', 'POST', {}),
      (error) => error.offline === true,
    )

    globalThis.fetch = async () => new Response(JSON.stringify({ success: false, message: 'Stok kurang' }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    })
    await assert.rejects(
      () => dashboardRequest('/receipts', 'POST', {}),
      (error) => error.offline === false && error.status === 409,
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('removeReceiptQueueEntry removes only matching clientId', () => {
  const entries = [
    makeQueueEntry('77777777-7777-4777-8777-777777777777'),
    makeQueueEntry('88888888-8888-4888-8888-888888888888'),
  ]
  const remaining = removeReceiptQueueEntry(entries, '77777777-7777-4777-8777-777777777777')
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].payload.clientId, '88888888-8888-4888-8888-888888888888')
})
