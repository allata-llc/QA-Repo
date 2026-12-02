const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { When, Then } = require('@cucumber/cucumber');
const { createUniqueCorrelationId } = require('../src/services/cope-pipeline');
const { toGatewayRequests } = require('../src/services/cope-batch');
const { pollUntilCompleted, submitRequests } = require('../src/services/cope-gateway');

// A real street with a random house number: never cached before, and no master-file entry needed.
function newAddress(usedLine1 = new Set()) {
  let line1;
  do line1 = `${randomInt(10000, 99999999)} BROAD STREET`; while (usedLine1.has(line1));
  usedLine1.add(line1);
  return { id: createUniqueCorrelationId('orch-new'), line1, city: 'NEW YORK', state: 'NY', postalCode: '10004', county: 'New York' };
}

function masterRecord(line1) {
  return { id: createUniqueCorrelationId('orch-cached'), line1, city: 'NEW YORK', state: 'NY', postalCode: '10004', county: 'New York' };
}

async function submitAndWait(world, addresses, timeoutMs) {
  const { statusUrl } = await submitRequests(world.copeConfig, toGatewayRequests(addresses));
  const status = await pollUntilCompleted(world.copeConfig, statusUrl, Date.now() + timeoutMs);
  world.copeStatuses = [status];
  world.orchSubmittedLine1 = addresses.map(address => address.line1.toUpperCase());
  world.orchResults = status.output?.results ?? [];
}

When('I submit {int} addresses that have never been submitted before and wait for the results', { timeout: 20 * 60 * 1000 }, async function (count) {
  const used = new Set();
  await submitAndWait(this, Array.from({ length: count }, () => newAddress(used)), 15 * 60 * 1000);
});

When('I submit a new address, the cached address {string} and another new address in that order and wait for the results', { timeout: 20 * 60 * 1000 }, async function (cachedLine1) {
  const used = new Set();
  await submitAndWait(this, [newAddress(used), masterRecord(cachedLine1), newAddress(used)], 15 * 60 * 1000);
});

Then('{int} results come back and none are served from the cache', function (count) {
  assert.equal(this.orchResults.length, count);
  const cached = this.orchResults.filter(result => result.cached === true);
  assert.equal(cached.length, 0, `${cached.length} new address(es) were served from the cache`);
});

Then('the results map back to the submitted addresses in order', function () {
  assert.deepEqual(this.orchResults.map(result => result.address?.line1?.toUpperCase()), this.orchSubmittedLine1);
});

Then('only the middle result is served from the cache', function () {
  assert.equal(this.orchResults.length, 3);
  assert.deepEqual(this.orchResults.map(result => result.cached === true), [false, true, false]);
});

Then('the orchestration reports the overall status {string}', function (expected) {
  const [status] = this.copeStatuses;
  const actual = status.output?.status ?? status.customStatus?.status;
  assert.equal(actual, expected, `Overall status was "${actual}"; output keys: ${Object.keys(status.output ?? {})}; customStatus: ${JSON.stringify(status.customStatus)}`);
});

module.exports = {};
