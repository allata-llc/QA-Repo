const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const countyByZip = require('./cope-county-by-zip.json');

const DEFAULT_WORKBOOK_DIR = path.resolve(__dirname, '..', '..', 'test');
const WORKBOOK_PATTERN = /^cope-results-.*\.xlsx$/i;

// Result workbooks have a two-row header; columns A-D are address, city, state, zip.
const FIRST_DATA_ROW = 3;

function workbookPaths(env = process.env) {
  if (env.COPE_RESULTS_WORKBOOKS) {
    return env.COPE_RESULTS_WORKBOOKS.split(',').map(entry => path.resolve(entry.trim())).filter(Boolean);
  }
  return fs.readdirSync(DEFAULT_WORKBOOK_DIR)
    .filter(name => WORKBOOK_PATTERN.test(name))
    .sort()
    .map(name => path.join(DEFAULT_WORKBOOK_DIR, name));
}

function cellText(cell) {
  const value = cell.value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return String(value.text ?? value.result ?? '').trim();
  return String(value).trim();
}

async function loadAddresses(files = workbookPaths()) {
  const seen = new Set();
  const addresses = [];

  for (const [fileIndex, file] of files.entries()) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(file);
    const sheet = workbook.worksheets[0];

    for (let rowNumber = FIRST_DATA_ROW; rowNumber <= sheet.rowCount; rowNumber++) {
      const row = sheet.getRow(rowNumber);
      const line1 = cellText(row.getCell(1));
      if (!line1) continue;

      const address = {
        line1,
        city: cellText(row.getCell(2)),
        state: cellText(row.getCell(3)),
        postalCode: cellText(row.getCell(4)).padStart(5, '0'),
        source: `${path.basename(file)} row ${rowNumber}`,
        clientRef: `S${fileIndex + 1}-R${String(rowNumber).padStart(2, '0')}`
      };

      const key = [address.line1, address.city, address.state, address.postalCode].join('|').toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      addresses.push(address);
    }
  }

  return addresses;
}

// Looks addresses up by line 1 so the workbooks stay the source of truth for city, state and zip.
async function selectAddresses(line1Values, files = workbookPaths()) {
  const available = await loadAddresses(files);
  return line1Values.map(line1 => {
    const match = available.find(address => address.line1.toUpperCase() === line1.toUpperCase());
    if (!match) throw new Error(`Address "${line1}" was not found in ${files.join(', ')}`);
    return match;
  });
}

function toGatewayRequests(addresses) {
  return addresses.map(({ clientRef, line1, city, state, postalCode }) => {
    const county = countyByZip[postalCode];
    if (!county) throw new Error(`No county mapped for zip ${postalCode} (${clientRef}); add it to cope-county-by-zip.json`);
    return {
      clientRef,
      locationNo: 1,
      buildingNo: 1,
      maxAgeDays: 365,
      address: { line1, city, state, postalCode, county }
    };
  });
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
  toGatewayRequests,
  workbookPaths
};
