const test = require('node:test');
const assert = require('node:assert/strict');
const {
  classifyResult,
  classifyResults,
  loadAddresses,
  selectAddresses,
  selectById,
  toGatewayRequests
} = require('../../src/services/cope-batch');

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

test('every master address has the required fields, a unique id and no duplicate address', () => {
  const addresses = loadAddresses();
  assert.ok(addresses.length > 0);
  assert.equal(new Set(addresses.map(a => a.id)).size, addresses.length);

  for (const a of addresses) {
    for (const field of ['id', 'line1', 'city', 'state', 'postalCode', 'county']) {
      assert.ok(a[field], `${a.id ?? a.line1} is missing ${field}`);
    }
    assert.match(a.postalCode, /^\d{5}$/, `${a.id} zip`);
    assert.match(a.state, /^[A-Z]{2}$/, `${a.id} state`);
  }

  const keys = addresses.map(a => [a.line1, a.city, a.state, a.postalCode].join('|').toUpperCase());
  assert.equal(new Set(keys).size, keys.length, 'duplicate address in addresses.json');
});

test('selects addresses by line 1 (case-insensitive) and by id, and throws for unknown ones', () => {
  assert.equal(selectAddresses(['75 broad street'])[0].id, 'NY-NYC-001');
  assert.equal(selectById(['NY-NYC-001'])[0].line1, '75 BROAD STREET');
  assert.throws(() => selectAddresses(['1 Nowhere Rd']), /not found/);
  assert.throws(() => selectById(['NOPE']), /not found/);
});

test('builds gateway requests with the record id as clientRef and a configurable maxAgeDays', () => {
  const [address] = selectById(['NY-NYC-001']);
  const [defaultRequest] = toGatewayRequests([address]);
  assert.equal(defaultRequest.clientRef, 'NY-NYC-001');
  assert.equal(defaultRequest.maxAgeDays, 365);
  assert.equal(defaultRequest.address.county, 'New York');
  assert.equal(toGatewayRequests([address], { maxAgeDays: 0 })[0].maxAgeDays, 0);
});
