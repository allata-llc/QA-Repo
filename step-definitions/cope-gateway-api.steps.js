const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Given, When, Then } = require('@cucumber/cucumber');
const { createUniqueCorrelationId } = require('../src/services/cope-pipeline');
const { selectById, toGatewayRequests } = require('../src/services/cope-batch');
const {
  buildSubmitBody,
  getAccessToken,
  log,
  parseJson,
  pollUntilCompleted,
  rawRequest,
  sleep,
  submitRequests
} = require('../src/services/cope-gateway');

const COMPLETION_TIMEOUT_MS = 15 * 60 * 1000;
// Master record used as the base for every request; tests override line1 or other fields as needed.
const [BASE_ADDRESS] = selectById(['NY-NYC-001']);
const { id: _id, ...BASE_ADDRESS_FIELDS } = BASE_ADDRESS;

// Anything that looks like a stack trace, a connection string or an internal file path.
const LEAK_PATTERN = /traceback|stack\s?trace|\bat\s+\S+\s+\(.*:\d+:\d+\)|\.(cs|py|js|ts):\d+|accountkey|sharedaccesskey|endpoint=sb:|defaultendpointsprotocol|System\.[A-Z]\w+Exception/i;

const validRow = (n = 1) => ({
  clientRef: `api-test-${n}`,
  locationNo: n,
  buildingNo: 1,
  maxAgeDays: 365,
  address: { ...BASE_ADDRESS_FIELDS }
});
const withAddress = overrides => ({ ...validRow(), address: { ...validRow().address, ...overrides } });
const withoutField = field => { const row = validRow(); delete row[field]; return row; };
const bodyWith = (config, ...rows) => JSON.stringify({ callbackUrl: config.callbackUrl, requests: rows });

const MALFORMED_LOOKUP_IDS = {
  'not-a-guid': 'not-a-guid',
  'sql-injection': "%27%20OR%201%3D1--",
  'path-traversal': '..%2F..%2Fhost%2Fadmin',
  'very-long-id': 'a'.repeat(300)
};

const INVALID_PAYLOADS = {
  'empty-body': () => '',
  'body-is-a-json-array': () => '[]',
  'too-many-requests': config => bodyWith(config, ...Array.from({ length: 201 }, (_, i) => validRow(i + 1))),
  'missing-client-ref': config => bodyWith(config, withoutField('clientRef')),
  'missing-max-age-days': config => bodyWith(config, withoutField('maxAgeDays')),
  'blank-line1': config => bodyWith(config, withAddress({ line1: '   ' })),
  'blank-city': config => bodyWith(config, withAddress({ city: '   ' })),
  'blank-postal-code': config => bodyWith(config, withAddress({ postalCode: '   ' })),
  'over-length-line1': config => bodyWith(config, withAddress({ line1: 'A'.repeat(201) })),
  'over-length-client-ref': config => bodyWith(config, { ...validRow(), clientRef: 'C'.repeat(101) }),
  'over-length-callback-url': () => JSON.stringify({ callbackUrl: `https://example.com/${'a'.repeat(200)}`, requests: [validRow()] }),
  'negative-max-age-days': config => bodyWith(config, { ...validRow(), maxAgeDays: -1 }),
  'location-no-not-a-number': config => bodyWith(config, { ...validRow(), locationNo: 'one' }),
  'oversized-body': config => bodyWith(config, { ...validRow(), clientRef: 'X'.repeat(2 * 1024 * 1024) }),
  'malformed-json': () => '{"callbackUrl": "https://example.com/hook", "requests": [',
  'missing-requests': config => JSON.stringify({ callbackUrl: config.callbackUrl }),
  'empty-requests': config => JSON.stringify({ callbackUrl: config.callbackUrl, requests: [] }),
  'requests-not-a-list': config => JSON.stringify({ callbackUrl: config.callbackUrl, requests: 'not-a-list' }),
  'missing-address': config => JSON.stringify({
    callbackUrl: config.callbackUrl,
    requests: [{ clientRef: 'api-test', locationNo: 1, buildingNo: 1, maxAgeDays: 365 }]
  }),
  'missing-line1': config => bodyWith(config, withAddress({ line1: undefined }))
};

function requestFor(line1, clientRef = 'api-test', options) {
  return toGatewayRequests([{ ...BASE_ADDRESS, clientRef: createUniqueCorrelationId(`${clientRef}-${BASE_ADDRESS.id}`), line1 }], options)[0];
}

async function tokenFor(world, credentials) {
  if (credentials === 'no token') return undefined;
  if (credentials === 'an invalid token') return 'not-a-real-token';
  return getAccessToken(world.copeConfig);
}

async function postSubmit(world, { token, body, callbackUrl } = {}) {
  const config = world.copeConfig;
  const payload = body ?? buildSubmitBody(config, [requestFor(BASE_ADDRESS.line1)], callbackUrl);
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
  this.apiSubmitted = await submitRequests(this.copeConfig, [requestFor(BASE_ADDRESS.line1)]);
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

When('I poll the status URL with each of these malformed lookup ids:', async function (table) {
  const { statusUrl, lookupId } = this.apiSubmitted;
  const token = await getAccessToken(this.copeConfig);
  this.apiPolls = [];
  for (const { lookupId: name } of table.hashes()) {
    const id = MALFORMED_LOOKUP_IDS[name];
    assert.ok(id, `Unknown malformed lookup id "${name}"`);
    const response = await rawRequest(statusUrl.replace(lookupId, id), { token });
    this.apiPolls.push({ name, ...response });
  }
});

Then('every poll responds with status 404 and does not leak internal details', function () {
  for (const poll of this.apiPolls) {
    assert.equal(poll.status, 404, `Polling "${poll.name}" returned HTTP ${poll.status}: ${poll.text}`);
    assert.ok(!LEAK_PATTERN.test(poll.text), `Polling "${poll.name}" exposes internal details: ${poll.text}`);
  }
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

Then('polling the status URL returns a pending, running or completed orchestration within {int} seconds', { timeout: 3 * 60 * 1000 }, async function (seconds) {
  const token = await getAccessToken(this.copeConfig);
  const deadline = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < deadline) {
    last = await rawRequest(this.apiSubmitted.statusUrl, { token });
    if (last.status === 200) {
      assert.ok(['Pending', 'Running', 'Completed'].includes(parseJson(last.text)?.runtimeStatus), last.text);
      return;
    }
    await sleep(2000);
  }
  assert.fail(`The polling id did not resolve within ${seconds}s; last response was HTTP ${last?.status}: ${last?.text}`);
});

Given('the address {string} has been processed by the gateway', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (line1) {
  const [result] = await submitAndComplete(this, [requestFor(line1, 'api-cache', { maxAgeDays: 0 })]);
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

When('I submit each of these spellings of the address again and wait for the results:', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (table) {
  this.apiVariantResults = await Promise.all(table.hashes().map(async ({ variant }) => {
    const [result] = await submitAndComplete(this, [requestFor(variant, 'api-cache')]);
    return { variant, result };
  }));
});

Then('every spelling is served from the cache with the same canonical key as the original address', function () {
  for (const { variant, result } of this.apiVariantResults) {
    assert.ok(result, `No result came back for "${variant}"`);
    assert.equal(result.cached, true, `"${variant}" was not served from the cache: ${JSON.stringify({ status: result.status, cached: result.cached })}`);
    assert.equal(result.canonical_key, this.apiOriginal.result.canonical_key, `"${variant}" has a different canonical key`);
  }
});

When('I submit {string} twice in one request and wait for the results', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (line1) {
  this.apiResults = await submitAndComplete(this, [requestFor(line1, 'api-dup-a'), requestFor(line1, 'api-dup-b')]);
});

Then('no address failed and the duplicates resolve to one canonical key', function () {
  assert.ok(this.apiResults.length >= 1, 'No results came back');
  assert.ok(this.apiResults.every(result => result.status === 'succeeded'), `A duplicate address failed: ${JSON.stringify(this.apiResults.map(r => r.status))}`);
  assert.equal(new Set(this.apiResults.map(result => result.canonical_key)).size, 1);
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
