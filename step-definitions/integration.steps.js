const assert = require('node:assert/strict');
const { Given, When, Then } = require('@cucumber/cucumber');

const mcpUrl = () => process.env.MCP_SERVER_URL?.trim();

// The deployed server can be slow on a cold start or a slow upstream lookup.
const MCP_REQUEST_TIMEOUT_MS = 120 * 1000;
const MCP_STEP_TIMEOUT_MS = 150 * 1000;

function mcpHeaders(world) {
  return {
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
    ...(world.mcpSessionId ? { 'Mcp-Session-Id': world.mcpSessionId } : {})
  };
}

async function readMcpResponse(response) {
  const body = await response.text();
  if (!body) return null;

  const eventData = body
    .split(/\r?\n/)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trim())
    .filter(Boolean)
    .pop();

  return JSON.parse(eventData || body);
}

async function sendMcpRequest(world, request) {
  const response = await world.request.post(mcpUrl(), {
    headers: mcpHeaders(world),
    data: request,
    timeout: MCP_REQUEST_TIMEOUT_MS
  });

  world.mcpSessionId = response.headers()['mcp-session-id'] || world.mcpSessionId;
  world.mcpResponse = await readMcpResponse(response);
  world.response = response;
}

Given('the MCP server integration is configured', function () {
  assert.ok(this.request, 'Integration request context was not initialized');
  this.mcpUrl = mcpUrl();
  assert.ok(this.mcpUrl, 'Missing required setting MCP_SERVER_URL. See README.md section 2.');
});

When('I initialize an MCP session', { timeout: MCP_STEP_TIMEOUT_MS }, async function () {
  await sendMcpRequest(this, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'cope-qa-tests', version: '1.0.0' }
    }
  });

  const notification = await this.request.post(this.mcpUrl, {
    headers: mcpHeaders(this),
    data: { jsonrpc: '2.0', method: 'notifications/initialized' },
    timeout: MCP_REQUEST_TIMEOUT_MS
  });
  assert.ok([200, 202].includes(notification.status()));
});

When('I list the MCP tools', { timeout: MCP_STEP_TIMEOUT_MS }, async function () {
  await sendMcpRequest(this, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {}
  });
});

Then('the MCP tool list response is valid', function () {
  assert.equal(this.response.status(), 200);
  assert.ok(Array.isArray(this.mcpResponse?.result?.tools), 'MCP tools/list response did not contain a tools array');
});

When('I call the MCP tool {string} with arguments:', { timeout: MCP_STEP_TIMEOUT_MS }, async function (name, docString) {
  await sendMcpRequest(this, {
    jsonrpc: '2.0',
    id: 100,
    method: 'tools/call',
    params: { name, arguments: JSON.parse(docString) }
  });
});

// Tool payload is structuredContent, or JSON text content as a fallback.
function toolResult(world) {
  const result = world.mcpResponse?.result;
  assert.ok(result, `No result in MCP response: ${JSON.stringify(world.mcpResponse)}`);
  if (result.structuredContent) return result.structuredContent;
  return JSON.parse(result.content?.[0]?.text ?? 'null');
}

function datasets(world) {
  const data = toolResult(world).data;
  assert.ok(data?.datasets, `Tool result has no datasets: ${JSON.stringify(toolResult(world)).slice(0, 500)}`);
  return data.datasets;
}

Then('the MCP tool result status is {string}', function (status) {
  assert.equal(this.mcpResponse?.result?.isError, false, 'Tool call was reported as a protocol-level error');
  assert.equal(toolResult(this).status, status);
});

Then('the MCP tool result error code is {string} and not retryable', function (code) {
  const { error } = toolResult(this);
  assert.equal(error?.code, code);
  assert.equal(error.retryable, false);
});

Then('the MCP dataset {string} has at least {int} record(s)', function (name, min) {
  const dataset = datasets(this)[name];
  assert.ok(dataset, `Dataset ${name} missing; got ${Object.keys(datasets(this)).join(', ')}`);
  assert.equal(dataset.error ?? null, null, `Dataset ${name} reported an error`);
  assert.ok(dataset.records.length >= min, `Dataset ${name} has ${dataset.records.length} records, expected at least ${min}`);
});

Then('every MCP dataset is empty without errors', function () {
  const entries = Object.entries(datasets(this));
  assert.ok(entries.length > 0, 'Tool returned no datasets');
  for (const [name, dataset] of entries) {
    assert.equal(dataset.error ?? null, null, `Dataset ${name} reported an error`);
    assert.equal(dataset.records.length, 0, `Dataset ${name} returned records for an address that should not exist`);
  }
});

Then('the MCP call is reported as a tool error', function () {
  assert.equal(this.mcpResponse?.result?.isError, true, `Expected isError=true, got ${JSON.stringify(this.mcpResponse).slice(0, 500)}`);
});