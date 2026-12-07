const queueKey = 'indo-telur-receipt-queue-v1'
export const unauthorizedEvent = 'indo-telur:unauthorized'

export function dashboardRequest(path = '', method = 'GET', body, signal) {
  return apiRequest('/api/dashboard' + path, method, body, signal)
}

export async function apiRequest(url, method = 'GET', body, signal) {
  let response
  try {
    response = await fetch(url, {
      method,
      signal,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch (error) {
    if (error.name === 'AbortError') throw error
    throw Object.assign(new Error('Server tidak dapat dijangkau.'), { offline: true })
  }
  const content = await response.json().catch(() => null)
  // Auth routes answer 401 for a wrong password; everywhere else it means the session ended.
  if (response.status === 401 && !url.startsWith('/api/auth/')) window.dispatchEvent(new Event(unauthorizedEvent))
  if (!response.ok || !content?.success) {
    throw Object.assign(new Error(content?.message || 'Server belum siap. Coba lagi.'), {
      status: response.status,
      offline: response.status >= 500,
    })
  }
  return content.data
}

export function readReceiptQueue() {
  try {
    const entries = JSON.parse(localStorage.getItem(queueKey) || '[]')
    return Array.isArray(entries) ? entries : []
  } catch {
    return []
  }
}

export function saveReceiptQueue(entries) {
  try {
    localStorage.setItem(queueKey, JSON.stringify(entries))
  } catch {
    throw new Error('Penyimpanan browser tidak tersedia untuk antrean nota.')
  }
}
