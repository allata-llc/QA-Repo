const ADDRESSES_FILE = '../../test-data/addresses.json';

function loadAddresses() {
  return require(ADDRESSES_FILE);
}

// Looks addresses up by line 1 (case-insensitive); the master file is the source for city, state, zip and county.
function selectAddresses(line1Values) {
  const available = loadAddresses();
  return line1Values.map(line1 => {
    const match = available.find(address => address.line1.toUpperCase() === line1.toUpperCase());
    if (!match) throw new Error(`Address "${line1}" was not found in addresses.json`);
    return match;
  });
}

function selectById(ids) {
  const available = loadAddresses();
  return ids.map(id => {
    const match = available.find(address => address.id === id);
    if (!match) throw new Error(`Address id "${id}" was not found in addresses.json`);
    return match;
  });
}

// clientRef defaults to the record id so every payload traces back to addresses.json.
function toGatewayRequests(addresses, { maxAgeDays = 365 } = {}) {
  return addresses.map(({ id, clientRef = id, line1, city, state, postalCode, county }) => ({
    clientRef,
    locationNo: 1,
    buildingNo: 1,
    maxAgeDays,
    address: { line1, city, state, postalCode, county }
  }));
}

// failed = the address did not complete; unmatched = it completed but COPE found no matching
// property; successful = completed and matched.
function classifyResult(result) {
  const metadata = result.data?.[0]?.responseMetadata;
  const line1 = result.address?.line1;
  const label = result.canonical_key ?? line1 ?? 'unknown';

  if (result.status !== 'succeeded' || result.error || !metadata) {
    return { outcome: 'failed', label, line1, reason: String(result.error ?? result.status ?? 'no data returned') };
  }
  if (metadata.matchType?.value === 'unmatched' || metadata.status === 'NOT_FOUND') {
    return { outcome: 'unmatched', label, line1, reason: metadata.unmatchedReason ?? 'unmatched' };
  }
  return { outcome: 'successful', label, line1, reason: metadata.matchType?.value ?? 'matched' };
}

function classifyResults(results) {
  const buckets = { successful: [], unmatched: [], failed: [] };
  for (const result of results) {
    const classified = classifyResult(result);
    buckets[classified.outcome].push(classified);
  }
  return buckets;
}

function formatSummary(buckets, requested) {
  const lines = [
    `Addresses submitted: ${requested}`,
    `Successful: ${buckets.successful.length}`,
    `Unmatched:  ${buckets.unmatched.length}`,
    `Failed:     ${buckets.failed.length}`
  ];
  for (const outcome of ['unmatched', 'failed']) {
    for (const entry of buckets[outcome]) lines.push(`  ${outcome}: ${entry.label} (${entry.reason})`);
  }
  return lines.join('\n');
}

module.exports = {
  classifyResult,
  classifyResults,
  formatSummary,
  loadAddresses,
  selectAddresses,
  selectById,
  toGatewayRequests
};
