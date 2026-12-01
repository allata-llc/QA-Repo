const assert = require('node:assert/strict');

const POLL_INTERVAL_MS = 15 * 1000;
const MAX_NOT_FOUND_POLLS = 8;
const TERMINAL_FAILURE_STATES = ['Failed', 'Terminated', 'Canceled'];

function log(message) {
  console.log(`[cope-gateway] ${message}`);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function gatewayConfig() {
  const clientSecret = process.env.COPE_CLIENT_SECRET?.trim();
  assert.ok(clientSecret, 'Set COPE_CLIENT_SECRET to run cope gateway scenarios');
  return {
    tenantId: process.env.COPE_TENANT_ID || '03e832ce-094d-4423-b864-c11e2a626509',
    clientId: process.env.COPE_CLIENT_ID || '7001531c-5800-47e6-bf98-5edb7a883817',
    apiId: process.env.COPE_API_ID || '6eb59948-6e24-4124-8383-3acbafcd0160',
    submitUrl: process.env.COPE_SUBMIT_URL || 'https://func-sn-data-dev-gateway.azurewebsites.net/api/submit',
    callbackUrl: process.env.COPE_CALLBACK_URL || 'https://httpbin.org/post',
    clientSecret
  };
}

// Client-credentials token for the gateway API. Requested fresh for each call so a long
// poll never outlives its token.
async function getAccessToken(config) {
  const response = await fetch(`https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.clientId,
      client_secret: config.clientSecret,
      scope: `api://${config.apiId}/.default`
    })
  });
  assert.ok(response.ok, `Token request failed: HTTP ${response.status}`);
  const body = await response.json();
  return body.access_token;
}

// Plain HTTP call that never throws on a non-2xx status, so negative tests can assert on it.
async function rawRequest(url, { method = 'GET', token, body, contentType = 'application/json' } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = contentType;
  const response = await fetch(url, { method, headers, body });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function buildSubmitBody(config, requests, callbackUrl = config.callbackUrl) {
  return JSON.stringify({ callbackUrl, requests });
}

async function submitRequests(config, requests, { callbackUrl } = {}) {
  const token = await getAccessToken(config);
  const response = await rawRequest(config.submitUrl, { method: 'POST', token, body: buildSubmitBody(config, requests, callbackUrl) });
  assert.ok(response.status >= 200 && response.status < 300, `Submit failed: HTTP ${response.status} ${response.text}`);

  const submit = parseJson(response.text);
  assert.ok(submit?.status_url, `Submit response has no status_url: ${response.text}`);
  log(`Accepted ${requests.length} address(es) with lookup id ${submit.lookup_id}.`);
  return { statusUrl: submit.status_url, lookupId: submit.lookup_id, httpStatus: response.status };
}

async function pollUntilCompleted(config, statusUrl, deadline) {
  let notFoundCount = 0;

  while (Date.now() < deadline) {
    const token = await getAccessToken(config);
    const response = await rawRequest(statusUrl, { token });
    // A 404 right after submit can mean the orchestration is not registered yet; allow a short window.
    if (response.status === 404 && notFoundCount < MAX_NOT_FOUND_POLLS) {
      notFoundCount++;
      log(`Status not found yet (attempt ${notFoundCount}/${MAX_NOT_FOUND_POLLS}); retrying.`);
      await sleep(POLL_INTERVAL_MS);
      continue;
    }
    assert.equal(response.status, 200, `Status poll failed: HTTP ${response.status} at ${statusUrl}`);
    const status = JSON.parse(response.text);
    log(`runtimeStatus=${status.runtimeStatus} phase=${status.customStatus?.phase ?? 'n/a'}`);

    if (status.runtimeStatus === 'Completed') return status;
    assert.ok(!TERMINAL_FAILURE_STATES.includes(status.runtimeStatus), `Orchestration ended as ${status.runtimeStatus}`);
    await sleep(POLL_INTERVAL_MS);
  }

  assert.fail(`Orchestration did not complete before the deadline: ${statusUrl}`);
}

module.exports = {
  buildSubmitBody,
  getAccessToken,
  gatewayConfig,
  log,
  parseJson,
  pollUntilCompleted,
  rawRequest,
  sleep,
  submitRequests
};
