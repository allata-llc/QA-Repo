const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Given, When, Then } = require('@cucumber/cucumber');
const { createUniqueCorrelationId } = require('../support/cope-pipeline');
const {
  classifyResults,
  formatSummary,
  selectAddresses,
  toGatewayRequests
} = require('../support/cope-batch');
const { gatewayConfig, log, pollUntilCompleted, submitRequests } = require('../support/cope-gateway');

Given('the Cope gateway integration is configured', function () {
  this.copeConfig = gatewayConfig();
  log(`Gateway configured: ${this.copeConfig.submitUrl}`);
});

When('I submit a property request through the cope gateway with client reference {string}, address line1 {string}, city {string}, state {string}, zip code {string} and county {string}',
  async function (clientRef, line1, city, state, zipCode, county) {
    const request = {
      clientRef: createUniqueCorrelationId(clientRef),
      locationNo: 1,
      buildingNo: 1,
      maxAgeDays: 365,
      address: { line1, city, state, postalCode: zipCode, county }
    };

    log(`Submitting property request "${request.clientRef}"...`);
    this.copeStatusUrls = [(await submitRequests(this.copeConfig, [request])).statusUrl];
    this.copeSubmittedCount = 1;
  });

// Addresses are looked up by line 1 in the result workbooks so the sheets stay the source of truth.
When('I submit these addresses from the cope results workbooks through the cope gateway:', { timeout: 5 * 60 * 1000 }, async function (table) {
  const expected = table.hashes();
  const selected = await selectAddresses(expected.map(row => row.address));
  this.copeExpected = expected;
  this.copeStatusUrls = [(await submitRequests(this.copeConfig, toGatewayRequests(selected))).statusUrl];
  this.copeSubmittedCount = selected.length;
});

Then('the cope orchestration completes within {int} seconds', { timeout: 20 * 60 * 1000 }, async function (timeoutSeconds) {
  assert.ok(this.copeStatusUrls?.length, 'No submission to poll - the submit step has not run');
  const deadline = Date.now() + timeoutSeconds * 1000;

  const statuses = [];
  for (const statusUrl of this.copeStatusUrls) {
    statuses.push(await pollUntilCompleted(this.copeConfig, statusUrl, deadline));
  }

  this.copeStatuses = statuses;
  this.copeResult = {
    succeeded: statuses.reduce((sum, status) => sum + (status.customStatus?.succeeded ?? 0), 0),
    failed: statuses.reduce((sum, status) => sum + (status.customStatus?.failed ?? 0), 0)
  };
});

Then('the cope results are classified as successful, unmatched or failed', function () {
  assert.ok(this.copeStatuses, 'No orchestration result - the completion step has not run');
  const results = this.copeStatuses.flatMap(status => status.output?.results ?? []);
  const buckets = classifyResults(results);
  const summary = formatSummary(buckets, this.copeSubmittedCount);
  console.log(`\n[cope-gateway] Result summary\n${summary}\n`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = ['successful', 'unmatched', 'failed'].map(outcome => `| ${outcome} | ${buckets[outcome].length} |`);
    const detail = ['unmatched', 'failed'].flatMap(outcome =>
      buckets[outcome].map(entry => `| ${outcome} | ${entry.label} | ${entry.reason} |`));
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      '### Cope gateway results', '', '| Outcome | Count |', '| --- | --- |', ...rows, '',
      ...(detail.length ? ['| Outcome | Address | Reason |', '| --- | --- | --- |', ...detail, ''] : [])
    ].join('\n'));
  }

  this.copeBuckets = buckets;
  const classified = buckets.successful.length + buckets.unmatched.length + buckets.failed.length;
  assert.equal(classified, this.copeSubmittedCount, 'Every submitted address must come back with a result');
});

Then('each address is reported with its expected outcome and reason', function () {
  assert.ok(this.copeBuckets, 'The results have not been classified yet');
  const classified = Object.values(this.copeBuckets).flat();

  for (const row of this.copeExpected) {
    const entry = classified.find(item => item.line1?.toUpperCase() === row.address.toUpperCase());
    assert.ok(entry, `No result came back for "${row.address}"`);
    assert.equal(entry.outcome, row.outcome, `"${row.address}" was ${entry.outcome} (${entry.reason}), expected ${row.outcome}`);
    if (row.reason) {
      assert.ok(String(entry.reason).includes(row.reason), `"${row.address}" reason was "${entry.reason}", expected "${row.reason}"`);
    }
  }
});

Then('the cope results report {int} successful, {int} unmatched and {int} failed', function (successful, unmatched, failed) {
  assert.ok(this.copeBuckets, 'The results have not been classified yet');
  assert.deepEqual(
    { successful: this.copeBuckets.successful.length, unmatched: this.copeBuckets.unmatched.length, failed: this.copeBuckets.failed.length },
    { successful, unmatched, failed }
  );
});

Then('the cope orchestration reports {int} succeeded and {int} failed', function (succeeded, failed) {
  assert.ok(this.copeResult, 'No orchestration result - the completion step has not run');
  assert.equal(this.copeResult.succeeded, succeeded);
  assert.equal(this.copeResult.failed, failed);
});

module.exports = {};
