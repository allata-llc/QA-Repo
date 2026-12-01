const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyResult, classifyResults, loadAddresses, toGatewayRequests } = require('../specs/support/cope-batch');

const result = (status, matchType, extra = {}) => ({
  canonical_key: `key-${status}-${matchType}`,
  status,
  data: [{ responseMetadata: { matchType: { value: matchType }, status: 'SUCCESS', ...extra } }]
});

test('classifies a parcel match as successful', () => {
  assert.equal(classifyResult(result('succeeded', 'parcel')).outcome, 'successful');
});

test('classifies matchType unmatched as unmatched and keeps the reason', () => {
  const classified = classifyResult(result('succeeded', 'unmatched', { unmatchedReason: 'address_mismatch' }));
  assert.equal(classified.outcome, 'unmatched');
  assert.equal(classified.reason, 'address_mismatch');
});

test('classifies NOT_FOUND as unmatched', () => {
  assert.equal(classifyResult(result('succeeded', 'unmatched', { status: 'NOT_FOUND' })).outcome, 'unmatched');
});

test('classifies a non-succeeded status, an error, or missing data as failed', () => {
  assert.equal(classifyResult(result('failed', 'parcel')).outcome, 'failed');
  assert.equal(classifyResult({ status: 'succeeded', error: 'boom', data: [] }).outcome, 'failed');
  assert.equal(classifyResult({ status: 'succeeded', data: [] }).outcome, 'failed');
});

test('classifyResults buckets every result exactly once', () => {
  const buckets = classifyResults([
    result('succeeded', 'parcel'),
    result('succeeded', 'unmatched'),
    result('failed', 'parcel'),
    result('succeeded', 'parcel')
  ]);
  assert.deepEqual(
    [buckets.successful.length, buckets.unmatched.length, buckets.failed.length],
    [2, 1, 1]
  );
});

test('classified results carry the address line so they can be matched to the input', () => {
  const classified = classifyResult({ ...result('succeeded', 'parcel'), address: { line1: '75 BROAD STREET' } });
  assert.equal(classified.line1, '75 BROAD STREET');
});

test('loads the unique addresses from the result workbooks with a county for each zip', async () => {
  const addresses = await loadAddresses();
  assert.ok(addresses.length > 0);
  assert.equal(new Set(addresses.map(a => a.clientRef)).size, addresses.length);

  const requests = toGatewayRequests(addresses);
  assert.ok(requests.every(r => r.address.line1 && r.address.county && /^\d{5}$/.test(r.address.postalCode)));
});
