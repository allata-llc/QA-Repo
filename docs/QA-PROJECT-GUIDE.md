# QA Project Guide

This guide explains what the QA suite automates, how to run each test, how to set up credentials, how the CI/CD pipeline works, and how to produce reports.

> **Known blocker:** the working-tree copy of `features/orchestrator/cope-orchestrator.feature` has line 53 as `    //Then the cope orchestration completes within 900 seconds`. Gherkin only accepts `#` for comments, so every Cucumber run fails at parse time until that line is changed to `#Then ...` or removed. This edit is uncommitted (it is not in `HEAD`).

---

## 1. What the project automates

The suite is a Cucumber (BDD) project in JavaScript, run with Node.js 18+ (the code uses global `fetch`). It has two kinds of tests:

| Kind | Tool | What it does |
|---|---|---|
| Unit tests | `node --test` | Checks the pure logic in `src/services/` (batch classification, pipeline helpers). No network. |
| BDD / integration tests | Cucumber + Playwright `request` | Calls real HTTP endpoints: the COPE gateway (Azure Function) and the MCP server. |

All feature files are tagged `@integration`, so they all need network access. Some need credentials.

### Scenarios

**A. Gateway API contract: `features/gateway/cope-gateway-api.feature`** (tags `@integration @cope @gateway-api`)
Runs against the COPE gateway submit/status API. Needs the gateway client secret.

| Scenario | What it checks |
|---|---|
| Missing or invalid token | Submit without a token or with a bad token is rejected (401/403). Polling without a token is rejected. |
| Invalid payloads (20 example rows) | Malformed requests return 400 and do not leak internal error details. |
| Unsafe callback URLs (8 examples) | Callback URLs that point to internal or unsafe targets (SSRF) are rejected with 400. |
| Valid submit | Returns 202 with a lookup id and a status URL. |
| Poll to completion | The status URL reaches a terminal state within 60 seconds. |
| Unknown or malformed lookup id | Returns 404. |
| Prompt injection in address | An injected instruction in the address field is not echoed or acted on in the output. |

**B. Gateway end-to-end: `features/gateway/cope-gateway-e2e.feature`** (tags `@integration @cope @live @gateway`, scenario also `@headless @batch`)
Submits four addresses from the master list (`test-data/addresses.json`) and expects one `successful`, two `unmatched`, and one `failed`. Run via the `test:integration:cope-e2e` script.

**C. Orchestrator logic: `features/orchestrator/cope-orchestrator.feature`** (tags `@integration @cope @orchestrator`)
Checks batch behaviour through the gateway:
- Cache hits return without a new submit.
- Address variants normalize to the same record.
- Addresses never submitted miss the cache.
- Mixed cached and new addresses keep their order.
- Duplicate addresses in one request are handled.
- Partial failure gives overall status `partial`.
- An unparseable address fails fast within 180 seconds (`UnParseableAddressError`).

Note: this file currently contains the parse error described above, and it references `docs/test_cases.md`, which does not exist.

**D. MCP server: `features/mcp/mcp-server.integration.feature`** (tags `@integration @mcp`)
Calls the MCP server at `MCP_SERVER_URL` (default `https://func-sn-data-dev-mcp.azurewebsites.net/mcp`). No credentials are needed. Covers:
- `tools/list` works.
- A NYC address returns TAX_LOT and BUILDING_FOOTPRINT records.
- A nonexistent address returns empty datasets.
- An NJ address returns empty results.
- The generic tool rejects NY state.
- Missing arguments and unknown tools return tool errors.

Total: 24 scenario blocks across the four files (outline rows expand the count).

---

## 2. Setup

```powershell
cd C:\Users\SnehaKota\CopeData
npm ci
npx playwright install        # or: npm run install-browsers
```

Create a local `.env` from `.env.example` (it is gitignored). Keys the current tests read:

| Variable | Used by | Default / notes |
|---|---|---|
| `COPE_CLIENT_SECRET` | Gateway tests (A, B, C) | **Required.** No default. |
| `COPE_TENANT_ID` | Gateway | `03e832ce-094d-4423-b864-c11e2a626509` |
| `COPE_CLIENT_ID` | Gateway | `7001531c-5800-47e6-bf98-5edb7a883817` |
| `COPE_API_ID` | Gateway (token scope) | `6eb59948-6e24-4124-8383-3acbafcd0160` |
| `COPE_SUBMIT_URL` | Gateway | `https://func-sn-data-dev-gateway.azurewebsites.net/api/submit` |
| `COPE_CALLBACK_URL` | Gateway (env only) | `https://httpbin.org/post` |
| `MCP_SERVER_URL` | MCP tests (D) | `https://func-sn-data-dev-mcp.azurewebsites.net/mcp` |

Other keys in `.env.example` (Service Bus, Blob storage, `PIPELINE_*`) are used only by `scripts/verify-storage-sas.js` or are not used by the current suite.

Do not commit `.env` or any secret values.

---

## 3. Credentials: what the client needs

**Short answer:** the gateway tests need a **dedicated Microsoft Entra app registration (service principal) for the QA repo, with a client secret**. They do not use a user account, an MFA login, or a token copied from another tool.

How it works (`src/services/cope-gateway.js`, `getAccessToken`):
- The test POSTs to `https://login.microsoftonline.com/<tenant>/oauth2/v2.0/token` with `grant_type=client_credentials`, `client_id`, `client_secret`, and `scope=api://<COPE_API_ID>/.default`.
- A new token is requested for each call. No token is stored in the repo.

What the client must create (one-time, by someone with rights in their Entra tenant):

1. **Create the app registration** for QA, for example `copedata-qa-tests`.
   ```powershell
   az login --tenant <TENANT_ID>
   az ad app create --display-name "copedata-qa-tests" --query appId -o tsv
   az ad sp create --id <APP_ID>
   ```
2. **Grant the app access to the gateway API.** Look up the app role on the gateway API, then assign it:
   ```powershell
   az ad app show --id <API_ID> --query "appRoles[].{id:id,value:value}" -o table
   az ad app permission add --id <APP_ID> --api <API_ID> --api-permissions <ROLE_ID>=Role
   az ad app permission admin-consent --id <APP_ID>
   ```
   Confirm with the gateway owner which app role (if any) is required. The repo does not show this.
3. **Create a client secret** and store it in the vault or GitHub secret store. Set an expiry and rotate it:
   ```powershell
   az ad app credential reset --id <APP_ID> --append --years 1 --query password -o tsv
   ```
4. **Set the values** (`COPE_CLIENT_ID` = app id, `COPE_TENANT_ID` = their tenant, `COPE_API_ID` = gateway API app id, `COPE_SUBMIT_URL` = their gateway submit URL).

Not needed for the current suite:
- A user identity or personal token.
- Azure Service Bus or Blob credentials. Only `scripts/verify-storage-sas.js` uses them.
- `ORG_REPO_TOKEN` or any other GitHub token. The CI workflow does not reference one.

The MCP tests need no credentials.

---

## 4. Running tests

Run all commands from the repo root.

### Unit tests
```powershell
npm run test:unit
```
Runs `tests/unit/**/*.test.js` with `node --test`. Currently 10 tests pass.

### Validate Gherkin (dry run)
```powershell
npm run test:validate
```
Fails until the parse error in `cope-orchestrator.feature` line 53 is fixed.

### Run each BDD group
| Test | Command |
|---|---|
| All integration tests | `npm run test:integration` |
| MCP server | `npm run test:integration:mcp` |
| Gateway API contract (A) | `npm run test:integration:cope-api` |
| Gateway end-to-end (B) | `npm run test:integration:cope-e2e` |
| Orchestrator (C) | `npm run test:integration:cope-orchestrator` |
| Non-integration BDD | `npm run test:bdd` (**selects zero scenarios** because every feature is tagged `@integration`) |

### Run one scenario
Use Cucumber's `--name` (matches scenario name text) or a line number:
```powershell
npx cucumber-js features/mcp/mcp-server.integration.feature:12
npx cucumber-js --name "Nonexistent address returns empty datasets"
```
Set `CUCUMBER_PUBLISH_ENABLED=false` (or add `--publish-quiet`) to hide the publish banner.

### Run everything
```powershell
npm run test:unit
npm run test:integration
```
`test:integration` needs `COPE_CLIENT_SECRET` for the gateway scenarios. Without it, those steps fail with the message "Set COPE_CLIENT_SECRET to run cope gateway scenarios".

### Storage check (optional, not part of Cucumber)
```powershell
npm run verify:storage
```

---

## 5. Reports

`npm run report` (the `test:bdd:report` script) runs the non-integration BDD suite, writes `reports/cucumber-report.json`, and then runs `scripts/generate-report.js` to create `reports/cucumber-report.html`. Because `test:bdd` selects zero scenarios, this report is currently empty, and it fails at the parse error.

To report on the integration suite, run:
```powershell
npx cucumber-js --tags "@integration" --format json:reports/cucumber-report.json
node scripts/generate-report.js
```
Open `reports/cucumber-report.html`. This command is not yet verified and needs the parse error fixed first.

The `reports/` folder is gitignored. In CI, the `bdd` job uploads `cucumber-bdd-report` (30-day retention).

### Batch COPE run (manual, dev)
`scripts/run-cope-test-results-dev.ps1` submits 50 addresses from an XLSX to the gateway and writes `reports/cope-<env>-submit.json` or `-result.json`.
- Requires `$env:COPE_CLIENT_SECRET`.
- **Known bug:** the script points to `test\COPE_Test_Results_50.xlsx`. The real file is `test-data\workbooks\COPE_Test_Results_50.xlsx`. It also hardcodes `C:\Users\SnehaKota\CopeData` and assumes `reports\` exists. Fix these before using it on another machine.

---

## 6. CI/CD pipeline

Single workflow: [.github/workflows/ci.yml](/C:/Users/SnehaKota/CopeData/.github/workflows/ci.yml), named **CI**.

### Triggers
- Push and pull request to `main`.
- Scheduled runs at `30 4 * * *` and `30 12 * * *` UTC (10:00 and 18:00 IST).
- Manual run (`workflow_dispatch`) with an `environment` choice of `dev`, `stage`, or `prod` (default `dev`).

### Jobs
| Job | Environment | What it does | Runs when |
|---|---|---|---|
| `unit` | none | `npm ci`, `npm run test:unit` | Always |
| `bdd` | yes | `test:validate`, then non-integration run, generate report, upload artifact | Always (currently fails at the parse error) |
| `preflight` | yes | Checks whether `COPE_CLIENT_SECRET` is set and writes a step summary (`has_gateway`) | Always |
| `integration` | yes | `npm run test:integration:mcp` against `MCP_SERVER_URL` | Always |
| `cope-pipeline-e2e` | yes | Runs e2e, then api and orchestrator steps (the latter two run even if e2e fails, via `if: !cancelled()`), 60-minute timeout | Only when `has_gateway == 'true'` |

If `COPE_CLIENT_SECRET` is missing from the environment, `cope-pipeline-e2e` is **skipped**, not failed. Check the preflight summary to confirm.

`copilot-setup-steps.yml` is only for the Copilot coding agent sandbox (install deps and Playwright). It does not run tests.

### Configuration the client must set

In GitHub: **Settings → Environments → `dev`** (create the others if used):

| Type | Name | Value |
|---|---|---|
| Secret | `COPE_CLIENT_SECRET` | The app registration secret from section 3 |
| Variable | `COPE_CLIENT_ID` | App registration (client) id |
| Variable | `COPE_TENANT_ID` | Their Entra tenant id |
| Variable | `COPE_API_ID` | Gateway API app id |
| Variable | `COPE_SUBMIT_URL` | Their gateway submit URL |
| Variable | `MCP_SERVER_URL` | Optional; defaults to the dev MCP URL |

The workflow's defaults point at the existing dev tenant and gateway. The client must override these variables if they use their own tenant or gateway. `COPE_CALLBACK_URL` is read by the code but is not wired into `ci.yml`.

### Manual run
1. GitHub → **Actions** → **CI** → **Run workflow**.
2. Choose `environment` (`dev`, `stage`, or `prod`).
3. Open the run, check the **preflight** summary, then the job logs.
4. Download `cucumber-bdd-report` from the run's artifacts.

### Maintaining the pipeline
- Keep `ci.yml`'s header comment in sync. It still mentions workflow files that no longer exist (`bdd-tests.yml`, `azure-portal-e2e.yml`).
- `package.json` has no `build` script, so there is nothing to build. Do not add a build step to Copilot setup unless a build script is added.
- Rotate `COPE_CLIENT_SECRET` before it expires (see section 3, step 3).
- Keep `workflow_dispatch` `environment` options in sync with the GitHub Environments that exist.

---

## 7. Known issues

1. **Gherkin parse error** in `features/orchestrator/cope-orchestrator.feature` line 53 (uncommitted). Change `//Then` to `#Then` or remove the line. This blocks `test:validate`, every integration run, the report, and the CI `bdd` job.
2. **`npm run test:bdd` runs zero scenarios** because all features are tagged `@integration`.
3. **`scripts/run-cope-test-results-dev.ps1`** has the wrong XLSX path and hardcoded local paths (section 5).
4. **`README-BDD.md` is out of date.** It says `src/pages/` exists (it does not), Node 16+ (use 18+), a single 06:00 UTC nightly run (the real schedule is 04:30 and 12:30 UTC), Service Bus/Blob setup, and `ORG_REPO_TOKEN` (not in `ci.yml`). Use this guide instead.
5. **`docs/test_cases.md`** is referenced by features but does not exist.
6. **Unverified:** whether the gateway requires a specific app role for the client app. Confirm with the gateway owner.
