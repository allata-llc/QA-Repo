const assert = require('node:assert/strict');
const { When, Then } = require('@cucumber/cucumber');
const { classifyResult, selectAddresses, toGatewayRequests } = require('../src/services/cope-batch');
const { pollUntilCompleted, submitRequests } = require('../src/services/cope-gateway');

const COMPLETION_TIMEOUT_MS = 15 * 60 * 1000;

When('I submit the master-file address {string} with callback URL {string} and wait for the results', { timeout: COMPLETION_TIMEOUT_MS + 60 * 1000 }, async function (line1, callbackUrl) {
  const requests = toGatewayRequests(selectAddresses([line1]));
  const { statusUrl } = await submitRequests(this.copeConfig, requests, { callbackUrl });
  this.callbackStatus = await pollUntilCompleted(this.copeConfig, statusUrl, Date.now() + COMPLETION_TIMEOUT_MS);
});

Then('the orchestration completes and the result is returned through polling', function () {
  assert.equal(this.callbackStatus.runtimeStatus, 'Completed');
  const results = this.callbackStatus.output?.results ?? [];
  assert.equal(results.length, 1, 'Expected exactly one result through polling');
  const { outcome, reason } = classifyResult(results[0]);
  assert.notEqual(outcome, 'failed', `The address failed (${reason}) although only the callback was broken`);
});

module.exports = {};
