const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Given, When, Then } = require('@cucumber/cucumber');
const { createUniqueCorrelationId } = require('../support/cope-pipeline');
const { selectAddresses, toGatewayRequests } = require('../support/cope-batch');
const {
  buildSubmitBody,
  getAccessToken,
  log,
  parseJson,
  pollUntilCompleted,
  rawRequest,
  submitRequests
} = require('../support/cope-gateway');

const COMPLETION_TIMEOUT_MS = 15 * 60 * 1000;
const NEW_YORK = { city: 'NEW YORK', state: 'NY', postalCode: '10004' };

// Anything that looks like a stack trace, a connection string or an internal file path.
const LEAK_PATTERN = /traceback|stack\s?trace|\bat\s+\S+\s+\(.*:\d+:\d+\)|\.(cs|py|js|ts):\d+|accountkey|sharedaccesskey|endpoint=sb:|defaultendpointsprotocol|System\.[A-Z]\w+Exception/i;

const INVALID_PAYLOADS = {
  'malformed-json': () => '{"callbackUrl": "https://example.com/hook", "requests": [',
  'missing-requests': config => JSON.stringify({ callbackUrl: config.callbackUrl }),
  'empty-requests': config => JSON.stringify({ callbackUrl: config.callbackUrl, requests: [] }),
  'requests-not-a-list': config => JSON.stringify({ callbackUrl: config.callbackUrl, requests: 'not-a-list' }),
  'missing-address': config => JSON.stringify({
    callbackUrl: config.callbackUrl,
    requests: [{ clientRef: 'api-test', locationNo: 1, buildingNo: 1, maxAgeDays: 365 }]
  }),
  'missing-line1': config => JSON.stringify({
    callbackUrl: config.callbackUrl,
    requests: [{
      clientRef: 'api-test', locationNo: 1, buildingNo: 1, maxAgeDays: 365,
      address: { city: 'NEW YORK', state: 'NY', postalCode: '10004', county: 'New York' }
    }]
  })
};

function requestFor(line1, clientRef = 'api-test', location = NEW_YORK) {
  return toGatewayRequests([{ clientRef: createUniqueCorrelationId(clientRef), line1, ...location }])[0];
}

async function tokenFor(world, credentials) {
  if (credentials === 'no token') return undefined;
  if (credentials === 'an invalid token') return 'not-a-real-token';
  return getAccessToken(world.copeConfig);
}

async function postSubmit(world, { token, body, callbackUrl } = {}) {
  const config = world.copeConfig;
  const payload = body ?? buildSubmitBody(config, [requestFor('75 BROAD STREET')], callbackUrl);
  world.apiResponse = await rawRequest(config.submitUrl, { method: 'POST', token, body: payload });
  world.apiSubmit = parseJson(world.apiResponse.text);
  log(`POST ${config.submitUrl} -> HTTP ${world.apiResponse.status}`);
}

async function submitAndComplete(world, requests) {
  const { statusUrl } = await submitRequests(world.copeConfig, requests);
  const status = await pollUntilCompleted(world.copeConfig, statusUrl, Date.now() + COMPLETION_TIMEOUT_MS);
  return status.output?.results ?? [];
}

When('I POST a valid property request to the gateway using {string}', async function (credentials) {
  await postSubmit(this, { token: await tokenFor(this, credentials) });
});

When('I POST a valid property request to the gateway', async function () {
  await postSubmit(this, { token: await getAccessToken(this.copeConfig) });
});

When('I POST a valid property request to the gateway with callback URL {string}', async function (callbackUrl) {
  await postSubmit(this, { token: await getAccessToken(this.copeConfig), callbackUrl });
});

When('I POST the {string} payload to the gateway', async function (payloadName) {
  const build = INVALID_PAYLOADS[payloadName];
  assert.ok(build, `Unknown payload "${payloadName}"`);
  await postSubmit(this, { token: await getAccessToken(this.copeConfig), body: build(this.copeConfig) });
});

Given('I have submitted a valid property request to the gateway', async function () {
  this.apiSubmitted = await submitRequests(this.copeConfig, [requestFor('75 BROAD STREET')]);
});

When('I poll the status URL using {string}', async function (credentials) {
  this.apiResponse = await rawRequest(this.apiSubmitted.statusUrl, { token: await tokenFor(this, credentials) });
});

When('I poll the status URL with a lookup id that does not exist', async function () {
  const { statusUrl, lookupId } = this.apiSubmitted;
  assert.ok(statusUrl.includes(lookupId), 'The status URL does not contain the lookup id');
  const unknownUrl = statusUrl.replace(lookupId, randomUUID());
  this.apiResponse = await rawRequest(unknownUrl, { token: await getAccessToken(this.copeConfig) });
});

Then('the gateway responds with status {int}', function (expectedStatus) {
  assert.equal(this.apiResponse.status, expectedStatus, `Expected HTTP ${expectedStatus} but got ${this.apiResponse.status}: ${this.apiResponse.text}`);
});

Then('the gateway rejects the request as unauthorized', function () {
  assert.ok([401, 403].includes(this.apiResponse.status), `Expected HTTP 401 or 403 but got ${this.apiResponse.status}: ${this.apiResponse.text}`);
});

Then('the error response does not leak internal details', function () {
  assert.ok(this.apiResponse.text.length > 0, 'The error response had no body, so the caller gets no clear error');
  assert.ok(!LEAK_PATTERN.test(this.apiResponse.text), `The error response exposes internal details: ${this.apiResponse.text}`);
});

Then('the response contains a lookup id and a status URL', function () {
  assert.ok(this.apiSubmit?.lookup_id, `No lookup_id in: ${this.apiResponse.text}`);
  assert.ok(this.apiSubmit?.status_url, `No status_url in: ${this.apiResponse.text}`);
});

Then('polling the status URL once returns a pending, running or completed orchestration', async function () {
  const response = await rawRequest(this.apiSubmitted.statusUrl, { token: await getAccessToken(this.copeConfig) });
  assert.equal(response.status, 200, `Expected the polling id to resolve at once but got HTTP ${response.status}`);
  assert.ok(['Pending', 'Running', 'Completed'].includes(parseJson(response.text)?.runtimeStatus), response.text);
});

Given('the address {string} has been processed by the gateway', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (line1) {
  const [result] = await submitAndComplete(this, [requestFor(line1, 'api-cache')]);
  assert.ok(result, 'The first submission returned no result');
  this.apiOriginal = { result };
});

When('I submit the address {string} again and wait for the results', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (line1) {
  this.apiResults = await submitAndComplete(this, [requestFor(line1, 'api-cache')]);
});

Then('the result is served from the cache', function () {
  assert.equal(this.apiResults.length, 1, 'Expected exactly one result');
  assert.equal(this.apiResults[0].cached, true, `Result was not served from the cache: ${JSON.stringify({ status: this.apiResults[0].status, cached: this.apiResults[0].cached })}`);
});

Then('the result has the same canonical key as the original address', function () {
  assert.equal(this.apiResults[0].canonical_key, this.apiOriginal.result.canonical_key);
});

When('I submit {string} twice in one request and wait for the results', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (line1) {
  this.apiResults = await submitAndComplete(this, [requestFor(line1, 'api-dup-a'), requestFor(line1, 'api-dup-b')]);
});

Then('no address failed and the duplicates resolve to one canonical key', function () {
  assert.ok(this.apiResults.length >= 1, 'No results came back');
  assert.ok(this.apiResults.every(result => result.status === 'succeeded'), `A duplicate address failed: ${JSON.stringify(this.apiResults.map(r => r.status))}`);
  assert.equal(new Set(this.apiResults.map(result => result.canonical_key)).size, 1);
});

When('I submit these addresses in order and wait for the results:', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (table) {
  this.apiSubmittedOrder = table.hashes().map(row => row.address.toUpperCase());
  const addresses = await selectAddresses(table.hashes().map(row => row.address));
  this.apiResults = await submitAndComplete(this, toGatewayRequests(addresses));
});

Then('the results are in the submitted order', function () {
  assert.deepEqual(this.apiResults.map(result => result.address?.line1?.toUpperCase()), this.apiSubmittedOrder);
});

When('I submit the address line {string} and wait for the results', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (line1) {
  this.apiResults = await submitAndComplete(this, [requestFor(line1, 'api-injection')]);
});

Then('the returned property data does not contain {string}', function (canary) {
  // The echoed input address is expected to contain the canary; only the agent's output must not.
  const agentOutput = this.apiResults.flatMap(result => result.data ?? []).map(entry => ({
    copeData: entry.copeData,
    propertyClass: entry.responseMetadata?.propertyClass,
    matchType: entry.responseMetadata?.matchType
  }));
  assert.ok(!JSON.stringify(agentOutput).includes(canary), `The agent output contains the injected value "${canary}"`);
});

module.exports = {};
