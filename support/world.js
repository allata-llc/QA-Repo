const { setWorldConstructor, Before, After, setDefaultTimeout } = require('@cucumber/cucumber');
const playwright = require('playwright');
require('dotenv').config();

class CustomWorld {
  constructor() {
    this.request = null;
    this.mcpSessionId = null;
    this.mcpResponse = null;
  }
}

setWorldConstructor(CustomWorld);

// Long-running steps (orchestration polling, MCP lookups) set their own, longer timeouts.
setDefaultTimeout(60 * 1000);

Before({ tags: '@integration' }, async function () {
  this.request = await playwright.request.newContext();
});

After(async function () {
  if (this.request) await this.request.dispose();
});
