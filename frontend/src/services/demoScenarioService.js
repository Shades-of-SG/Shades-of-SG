import { API_URL } from './apiConfig'

function authHeaders(token, includeJson = false) {
  return {
    ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

async function parseJson(response) {
  const contentType = response.headers.get('content-type') || ''
  if (!contentType.includes('application/json')) {
    throw new Error('Server returned an invalid response.')
  }
  const json = await response.json()
  if (!response.ok) {
    throw new Error(json.message || `Request failed (${response.status})`)
  }
  return json
}

export async function listDemoScenarios(token) {
  const res = await fetch(`${API_URL}/demo-scenarios`, {
    headers: authHeaders(token),
  })
  return parseJson(res)
}

export async function captureDemoScenario(payload, token) {
  const res = await fetch(`${API_URL}/demo-scenarios/capture`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function resetDemoScenario(id, token) {
  const res = await fetch(`${API_URL}/demo-scenarios/${id}/reset`, {
    method: 'POST',
    headers: authHeaders(token),
  })
  return parseJson(res)
}

export async function resetAllDemoScenarios(token) {
  const res = await fetch(`${API_URL}/demo-scenarios/reset-all`, {
    method: 'POST',
    headers: authHeaders(token),
  })
  return parseJson(res)
}

export async function deleteDemoScenario(id, token) {
  const res = await fetch(`${API_URL}/demo-scenarios/${id}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  })
  return parseJson(res)
}

export async function addDemoAssistantPreset(scenarioId, payload, token) {
  const res = await fetch(`${API_URL}/demo-scenarios/${scenarioId}/presets`, {
    method: 'POST',
    headers: authHeaders(token, true),
    body: JSON.stringify(payload),
  })
  return parseJson(res)
}

export async function deleteDemoAssistantPreset(scenarioId, presetId, token) {
  const res = await fetch(`${API_URL}/demo-scenarios/${scenarioId}/presets/${presetId}`, {
    method: 'DELETE',
    headers: authHeaders(token),
  })
  return parseJson(res)
}
