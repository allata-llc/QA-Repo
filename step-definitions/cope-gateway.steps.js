const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Given, When, Then } = require('@cucumber/cucumber');
const {
  classifyResults,
  formatSummary,
  selectAddresses,
  toGatewayRequests
} = require('../src/services/cope-batch');
const { gatewayConfig, log, pollUntilCompleted, submitRequests } = require('../src/services/cope-gateway');

Given('the Cope gateway integration is configured', function () {
  this.copeConfig = gatewayConfig();
  log(`Gateway configured: ${this.copeConfig.submitUrl}`);
});

// Addresses are looked up by line 1 in test-data/addresses.json.
async function submitMasterAddresses(world, table, options) {
  const expected = table.hashes();
  const selected = selectAddresses(expected.map(row => row.address));
  world.copeExpected = expected;
  world.copeStatusUrls = [(await submitRequests(world.copeConfig, toGatewayRequests(selected, options))).statusUrl];
  world.copeSubmittedCount = selected.length;
}

When('I submit these addresses from the master address file through the cope gateway:', { timeout: 5 * 60 * 1000 }, async function (table) {
  await submitMasterAddresses(this, table, { maxAgeDays: 0 });
});

When('I submit these addresses from the master address file through the cope gateway, allowing cached results:', { timeout: 5 * 60 * 1000 }, async function (table) {
  await submitMasterAddresses(this, table, { maxAgeDays: 365 });
});

Then('the cope orchestration completes within {int} seconds', { timeout: 20 * 60 * 1000 }, async function (timeoutSeconds) {
  assert.ok(this.copeStatusUrls?.length, 'No submission to poll - the submit step has not run');
  const deadline = Date.now() + timeoutSeconds * 1000;

  const statuses = [];
  for (const statusUrl of this.copeStatusUrls) {
    statuses.push(await pollUntilCompleted(this.copeConfig, statusUrl, deadline));
  }

  this.copeStatuses = statuses;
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

module.exports = {};
