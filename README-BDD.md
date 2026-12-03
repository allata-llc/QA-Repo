Setup and run Cucumber + Playwright BDD

Prerequisites
- Node.js 16+

Install dependencies:

```bash
npm install
```

Install Playwright browsers:

```bash
npm run install-browsers
```

Run the BDD scenarios (Cucumber):

```bash
npm run test:bdd
```

Browser scenarios have been replaced by API scenarios (Cope gateway, orchestrator, callback and MCP),
which are opt-in via the `@integration` tag.

Install the dependencies and create local configuration:

```powershell
npm install
Copy-Item .env.example .env
```

The MCP scenarios call the deployed MCP server (`MCP_SERVER_URL`, default
`https://func-sn-data-dev-mcp.azurewebsites.net/mcp`). Run them with:

```powershell
npm run test:integration:mcp
```

Notes
- Feature files live in `features/`, grouped by area (`gateway`, `orchestrator`, `callback`, `mcp`).
- Cucumber World and hooks are in `support/world.js`; `cucumber.js` holds the paths and `require` globs.
- Step definitions are in `step-definitions/`; the MCP steps are in `integration.steps.js`.
- `src/services/` holds the clients and domain logic the steps call.
- Test data is in `test-data/` and unit tests in `tests/unit/`.

## Gateway authentication

The Cope gateway scenarios use the OAuth **client-credentials** flow with a dedicated app registration. No user signs in, so there is no session or MFA to expire.

- Set `COPE_CLIENT_SECRET` in `.env` locally, or as a secret in the GitHub Environment `dev` in CI.
- `COPE_TENANT_ID`, `COPE_CLIENT_ID`, `COPE_API_ID`, `COPE_SUBMIT_URL` and `COPE_CALLBACK_URL` are optional overrides; their defaults are in `src/services/cope-gateway.js`.
- The client secret has an expiry date. Rotate it before it expires.
- The MCP scenarios need no credentials.

## CI/CD (GitHub Actions)

A single workflow, **`.github/workflows/ci.yml`**, runs all jobs (`copilot-setup-steps.yml`
is separate - it's the file GitHub's Copilot coding agent uses to prep its own sandbox, not
a test job).

Every test job runs on each push/PR to `main`, plus scheduled runs at 04:30 and 12:30 UTC
to catch environment drift on quiet days.

- **`unit`** - `npm run test:unit` (`node --test`) over `tests/unit/`. Pure logic, no network.
- **`bdd`** - `npm run test:validate`, a Cucumber `--dry-run` that parses every feature file
  and binds each step to a definition without executing it, so undefined/ambiguous/renamed
  steps fail the build.
- **`integration`** - MCP server tests against the deployed MCP server. No credentials needed.
- **`cope-pipeline-e2e`** - the Cope gateway scenarios: live end-to-end submit and poll,
  gateway API contract, orchestrator, and callback failure tests. Needs `COPE_CLIENT_SECRET`.

A **`preflight`** job reports whether `COPE_CLIENT_SECRET` is configured and publishes it as a
job output; `cope-pipeline-e2e` gates on that output, so an unconfigured job is
**skipped** (a skipped job does not fail the run) instead of failing with a
missing-credentials error. This indirection is necessary because the `secrets` context is
not available in job or step `if:` conditions. Nothing uses `continue-on-error` - a failing
test always fails its job.

The gateway URL and IDs default to the dev values and can be overridden with repository
or environment variables of the same names (`COPE_SUBMIT_URL`, `COPE_CLIENT_ID`,
`COPE_TENANT_ID`, `COPE_API_ID`, `MCP_SERVER_URL`).

All jobs read an `environment` input (`dev`/`stage`/`prod`, default `dev`) so
environment-specific variables/secrets can be configured per GitHub Environment (Settings >
Environments) without editing the workflow.
