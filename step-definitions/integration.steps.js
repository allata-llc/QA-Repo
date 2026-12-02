const assert = require('node:assert/strict');
const { Given, When, Then } = require('@cucumber/cucumber');

const mcpUrl = () => process.env.MCP_SERVER_URL || 'http://127.0.0.1:7071/mcp';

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
    data: request
  });

  world.mcpSessionId = response.headers()['mcp-session-id'] || world.mcpSessionId;
  world.mcpResponse = await readMcpResponse(response);
  world.response = response;
}

Given('the MCP server integration is configured', function () {
  assert.ok(this.request, 'Integration request context was not initialized');
  this.mcpUrl = mcpUrl();
});

When('I initialize an MCP session', async function () {
  await sendMcpRequest(this, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'agenticai-bdd-tests', version: '1.0.0' }
    }
  });

  const notification = await this.request.post(this.mcpUrl, {
    headers: mcpHeaders(this),
    data: { jsonrpc: '2.0', method: 'notifications/initialized' }
  });
  assert.ok([200, 202].includes(notification.status()));
});

When('I list the MCP tools', async function () {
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

module.exports = {};