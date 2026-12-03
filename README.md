# Cope QA test suites

Automated tests for the Cope property-data pipeline: the Cope **gateway** (submit + poll API), the
**orchestrator** behind it, **callback** handling, and the **MCP server** that provides public-record
lookups. Scenarios are written in Gherkin and run with [Cucumber.js](https://github.com/cucumber/cucumber-js);
HTTP calls use Node's `fetch` and Playwright's API request client (no browser is launched).

All scenarios run against **deployed** environments, configured entirely through environment
variables (see [section 2](#2-authentication-and-configuration)). Nothing is mocked except the pure
logic covered by the unit tests.

## Contents

1. [Local setup](#1-local-setup)
2. [Authentication and configuration](#2-authentication-and-configuration)
3. [Test suites](#3-test-suites)
4. [CI/CD integration](#4-cicd-integration)
5. [Repository layout](#5-repository-layout)

---

## 1. Local setup

### Prerequisites

- **Node.js 22 LTS** (minimum 21: `npm run test:unit` uses a glob in `node --test`, which older
  versions don't support).
- Outbound HTTPS access to `login.microsoftonline.com`, the gateway host, the MCP host and
  `httpbin.org` (callback target).
- A test app registration with the `Submit` and `Polling` roles on the gateway API, and its client
  secret (see [section 2](#2-authentication-and-configuration)). These are only needed for the Cope
  suites; the unit, validation and MCP suites run without them.

### Install

```powershell
npm ci
Copy-Item .env.example .env      # macOS/Linux: cp .env.example .env
```

Replace every `<placeholder>` in `.env` with the values for your environment. The file is git-ignored
and loaded automatically by `support/world.js` through `dotenv`. Environment variables that are already
set take precedence over `.env`.

You don't need to install Playwright browsers: the suites only use Playwright's HTTP client.

### Smoke check

```powershell
npm run test:unit        # pure logic, no network
npm run test:validate    # every feature file binds to step definitions
npm run test:integration:mcp        # needs MCP_SERVER_URL
npm run test:integration:cope-e2e   # needs all COPE_* settings
```

To run a single scenario or tag, pass Cucumber arguments after `--`:

```powershell
npx cucumber-js --tags "@gateway-api and @ssrf"
npx cucumber-js features/orchestrator/cope-orchestrator.feature:13
```

---

## 2. Authentication and configuration

The Cope gateway is protected by Microsoft Entra ID. The tests use the OAuth 2.0
**client-credentials** flow with a dedicated app registration. No user signs in, so there is no
session, MFA or interactive login to expire. A fresh token is requested for every call
(`src/services/cope-gateway.js`), so long polls never outlive their token.

Token request: `POST https://login.microsoftonline.com/{COPE_TENANT_ID}/oauth2/v2.0/token` with
scope `api://{COPE_API_ID}/.default`.

### Test app registration and roles

The gateway API app registration exposes two **application roles**. The test app registration
needs both:

| Role | Needed for |
| --- | --- |
| `Submit` | `POST` to the submit endpoint |
| `Polling` | `GET` on the status URL returned by the submit |

One-time setup per environment, done by an Entra ID administrator:

1. Create (or reuse) an app registration for the tests and add a client secret. Its
   *Application (client) ID* becomes `COPE_CLIENT_ID` and the secret becomes `COPE_CLIENT_SECRET`.
2. On the test app registration, open *API permissions > Add a permission > My APIs*, select the
   gateway API, choose *Application permissions*, and tick `Submit` and `Polling`.
3. Click *Grant admin consent*. Until consent is granted, the role assignment is not active.

The same assignment with the Azure CLI:

```powershell
$api    = az ad sp show --id <gateway-api-app-id> | ConvertFrom-Json
$client = az ad sp show --id <test-client-app-id> | ConvertFrom-Json
foreach ($role in 'Submit', 'Polling') {
  $roleId = ($api.appRoles | Where-Object value -eq $role).id
  az rest --method POST `
    --url "https://graph.microsoft.com/v1.0/servicePrincipals/$($client.id)/appRoleAssignments" `
    --body (@{ principalId = $client.id; resourceId = $api.id; appRoleId = $roleId } | ConvertTo-Json)
}
```

If the roles are missing, the token request still succeeds, but the gateway rejects every call with
`401`/`403`. Only the two "submitting without valid credentials" scenarios still pass, because
they expect a rejection. Every scenario that submits a real request fails.

### Settings

All settings are required and have no defaults. If any are missing, the suite fails at its first
step and lists every missing name. `.env.example` contains the full list with placeholders.

| Variable | Secret | Used by | Purpose |
| --- | --- | --- | --- |
| `COPE_TENANT_ID` | No | Cope suites | Directory (tenant) ID of the Entra ID tenant that hosts the gateway API |
| `COPE_CLIENT_ID` | No | Cope suites | Application (client) ID of the test app registration |
| `COPE_CLIENT_SECRET` | **Yes** | Cope suites | Client secret of the test app registration |
| `COPE_API_ID` | No | Cope suites | Application (client) ID of the gateway API app registration; the token scope is `api://<id>/.default` |
| `COPE_SUBMIT_URL` | No | Cope suites | Gateway submit endpoint, e.g. `https://<gateway-host>/api/submit` |
| `COPE_CALLBACK_URL` | No | Cope suites | Callback URL sent with each submission. Any public HTTPS endpoint that accepts a `POST`, e.g. `https://httpbin.org/post` |
| `MCP_SERVER_URL` | No | MCP suite | MCP server endpoint, e.g. `https://<mcp-host>/mcp` (**no auth**) |

Use one set of values per target environment (dev, stage, prod). Keep in mind that the gateway suites
submit real requests and the API suite sends deliberately malicious payloads (SSRF, injection,
oversized bodies). Agree on this with the service owners before pointing the suites at production.

**Operational notes**

- `Token request failed: HTTP 400/401` means the tenant, client ID or secret is wrong, or the secret
  has expired. A `401`/`403` from the gateway itself means the roles above are missing or not consented.
- **Client secrets expire.** Note the expiry date in Entra ID and rotate the secret, both in `.env`
  and in the CI secret store, before then.
- Never commit `.env` or the secret. In CI, store it as a secret variable (see [section 4](#4-cicd-integration)).

---

## 3. Test suites

Each suite has its own npm script and is selected by a Cucumber tag. Scenario counts below are as of
handover.

| Suite | Command | Feature file | Scenarios | Needs | Typical duration |
| --- | --- | --- | --- | --- | --- |
| Unit | `npm run test:unit` | `tests/unit/*.test.js` | 10 tests | nothing | seconds |
| Feature validation | `npm run test:validate` | all | all (dry run) | nothing | seconds |
| MCP server | `npm run test:integration:mcp` | `features/mcp/mcp-server.integration.feature` | 7 | `MCP_SERVER_URL` | < 1 min |
| Cope pipeline E2E | `npm run test:integration:cope-e2e` | `features/gateway/cope-gateway-e2e.feature` | 1 | `COPE_*` | a few min |
| Cope gateway API contract | `npm run test:integration:cope-api` | `features/gateway/cope-gateway-api.feature` | 36 | `COPE_*` | several min |
| Cope orchestrator | `npm run test:integration:cope-orchestrator` | `features/orchestrator/cope-orchestrator.feature` | 7 | `COPE_*` | several min |
| Cope callback failures | `npm run test:integration:cope-callback` | `features/callback/cope-callback.feature` | 4 | `COPE_*` | several min |

`npm run test:integration` runs every integration scenario (all of the above except unit and
validation) in one go.

### Unit (`tests/unit/`)
Pure logic with no network access: result classification (successful / unmatched / failed),
address selection from `test-data/addresses.json`, and request building. These run fast and are
deterministic, so run them on every commit.

### Feature validation (`test:validate`)
A Cucumber `--dry-run`: it parses every feature file and binds each step to a step definition
without executing anything. It catches undefined, ambiguous or renamed steps, which is the most
common break a code change introduces, and it needs no environment.

### MCP server (`@mcp`)
Calls the deployed MCP server over JSON-RPC/HTTP: it initializes a session, lists tools and calls
the public-record lookup tools (NYC, NJ, other states). It checks that known addresses return
tax-lot and building records, that unknown addresses return empty datasets rather than invented
data, and that invalid input (wrong tool for the state, missing arguments, unknown tool) is rejected.

### Cope pipeline E2E (`@cope and @live`)
The happy-path smoke test. It submits four addresses from the master address file
(`test-data/addresses.json`) through the gateway, polls the status URL until the orchestration
completes, and asserts the expected breakdown: 1 successful, 2 unmatched (`not_found`,
`address_mismatch`) and 1 failed (`UnParseableAddressError`). It submits with `maxAgeDays: 0`, so
the cache is bypassed.

### Cope gateway API contract (`@gateway-api`)
Black-box contract and security checks on the gateway itself:
- `@auth`: no or invalid token is rejected (submit and poll).
- `@validation`: 20 malformed payloads each return a clean `400` that doesn't leak internal details.
- `@ssrf`: callback URLs pointing at private, loopback, metadata or `file://` targets are rejected.
- `@polling`: a valid submit returns `202` with a lookup id and status URL, which resolves within
  60 s; unknown or malformed lookup ids return `404`, not a `5xx`.
- `@injection`: a prompt-injection instruction in the address field is not followed.

### Cope orchestrator (`@orchestrator`)
Behaviour of the orchestration behind the gateway:
- `@cache` / `@normalization`: a repeated address is served from the cache, and equivalent spellings
  (case, whitespace, `St` vs `STREET`) share one cache key.
- `@cache-combinations`: new addresses miss the cache; mixed cached and new batches map back to
  their inputs in order.
- `@orchestration`: duplicate addresses in one request resolve to one canonical key.
- `@partial-failure`: one bad address among good ones gives an overall `partial` status.
- `@fail-fast`: a permanently unparseable address fails quickly instead of being retried.

### Cope callback failures (`@callback`)
Submits with callback URLs that return `500`, `503`, `400` or `404` (via `httpbin.org/status/...`) and
asserts that the orchestration still completes and the result is still available through polling.
Callback retries and backoff are **not** asserted, because the callback target is a public echo
service the tests can't inspect.

### Test data and data-dependent expectations
- `test-data/addresses.json`: the master address file. Scenarios refer to addresses by line 1, and
  the lookup fails loudly if an address is missing.
- Some expectations depend on the upstream property data rather than on configuration, for example
  the E2E breakdown (which addresses are matched, `not_found` or `address_mismatch`) and the
  NYC/NJ records in the MCP suite. If the upstream data changes, update the expected values in the
  feature files.
- The callback suite uses `httpbin.org/status/<code>` as a callback that fails on purpose. That
  target is hardcoded in `features/callback/cope-callback.feature`, independent of `COPE_CALLBACK_URL`.

### Reports
- Console: Cucumber's progress output. The Cope E2E suite also prints a successful/unmatched/failed
  summary (and writes it to the job summary when running in GitHub Actions).
- JUnit XML, for CI test tabs: append `-- --format junit:reports/<name>.xml` to any Cucumber
  script. The `reports/` folder must exist first.
- HTML: `npm run report` runs **all** feature files (including the live Cope suites, so it needs
  every setting) and writes `reports/cucumber-report.html`.

---

## 4. CI/CD integration

The `ci-examples/` folder contains two **reference** pipelines. Treat them as guidelines, not
drop-in files:

| File | Status |
| --- | --- |
| [`ci-examples/github-actions.yml`](ci-examples/github-actions.yml) | The workflow the suites ran under during development (GitHub Actions). Proven, but GitHub-specific. |
| [`ci-examples/azure-pipelines.yml`](ci-examples/azure-pipelines.yml) | An Azure DevOps translation of the same design. **Not yet run on ADO**, so review it and validate it on a branch first. |

### What any pipeline needs

1. **Node 22** and `npm ci`. No Playwright browser install is needed.
2. **All settings from [section 2](#2-authentication-and-configuration)**, with `COPE_CLIENT_SECRET`
   stored as a secret. Keep one set of values per target environment.
3. **One step per suite**, using the npm scripts in [section 3](#3-test-suites). Recommended grouping:
   - Fast, no secret, every commit/PR: `test:unit`, `test:validate`.
   - Live, no secret: `test:integration:mcp`.
   - Live, needs the secret: the four `test:integration:cope-*` suites. Run them sequentially in one
     job, and let each one run even when an earlier one failed, so a single run reports every failure.
4. **Generous timeouts** for the Cope job: allow 90 min. Scenarios poll orchestrations for up to 180 s
   each.
5. **A schedule** (the reference runs twice daily) to catch environment drift when nobody is pushing
   code.
6. **Test results**: add `--format junit:reports/<suite>.xml` and publish the files so failures show
   up in the CI test tab.

### Azure DevOps

Use the [`ci-examples/azure-pipelines.yml`](ci-examples/azure-pipelines.yml) reference as a starting point:

1. **Variable group per environment.** In *Pipelines > Library*, create `cope-qa-dev` (and later
   `cope-qa-stage`, `cope-qa-prod`) containing every setting from
   [section 2](#2-authentication-and-configuration). Click the lock icon on `COPE_CLIENT_SECRET` to mark
   it secret. Authorize the group for the pipeline. Alternatively, link the group to an Azure Key
   Vault that holds the secret.
2. **Map the secret explicitly.** ADO does not expose secret variables to scripts automatically. Each
   step that runs a Cope suite needs:
   ```yaml
   env:
     COPE_CLIENT_SECRET: $(COPE_CLIENT_SECRET)
   ```
   Non-secret group variables are exposed as environment variables automatically. Don't map
   them with `$(VAR)`: if one is undefined, ADO passes the literal text `$(VAR)` instead of leaving it
   empty.
3. **Keep the suites running after a failure.** Give each Cope suite step
   `condition: succeededOrFailed()`. This is the ADO equivalent of GitHub's `if: ${{ !cancelled() }}`:
   the step runs whether or not earlier steps failed, but not when the run is cancelled.
4. **Publish results** with `PublishTestResults@2` (`testResultsFormat: JUnit`,
   `condition: succeededOrFailed()`).
5. **Environment selection.** The reference takes an `environment` runtime parameter (`dev`/`stage`/`prod`)
   that picks the variable group `cope-qa-<environment>`, so new environments need no YAML changes.
6. **Triggers.** For Azure Repos, configure PR validation through a *branch policy* on `main`. The
   `pr:` block only applies to GitHub/Bitbucket-hosted repos. Scheduled runs use `schedules:` with
   `always: true`, so they run even when there are no new commits.
7. **Missing secret.** In the reference, a missing secret fails the Cope job with a clear error. In
   the GitHub version, it skips the job instead.

### GitHub Actions (reference)

[`ci-examples/github-actions.yml`](ci-examples/github-actions.yml) is the workflow used during
development. To reuse it, copy it to `.github/workflows/ci.yml`. Its design:

- Jobs: `unit`, `bdd` (feature validation), `integration` (MCP) and `cope-pipeline-e2e` (the four Cope
  suites as sequential steps).
- Runs on push and PR to `main`, twice daily (04:30 and 12:30 UTC) and on manual dispatch with an
  `environment` input.
- `COPE_CLIENT_SECRET` is a secret in a GitHub Environment (`dev`, ...). The other settings are
  variables with the same names in that environment.
- A `preflight` job detects whether the secret is configured. If it isn't, the Cope job is *skipped*
  instead of failing. This indirection is needed because `secrets` can't be read in `if:` conditions.
- The later Cope steps use `if: ${{ !cancelled() }}`, so every suite reports even when an earlier
  one fails. `continue-on-error` is never used, so a failing test always fails the job.

---

## 5. Repository layout

```text
features/            Gherkin feature files, grouped by area (gateway, orchestrator, callback, mcp)
step-definitions/    Step implementations (MCP steps are in integration.steps.js)
support/world.js     Cucumber World, hooks, default step timeout, dotenv loading
src/services/        Gateway client (auth, submit, poll) and result/batch logic used by the steps
test-data/           Master address file used by the scenarios
tests/unit/          node:test unit tests for src/services
scripts/             HTML report generator
ci-examples/         Reference CI pipelines (GitHub Actions, Azure DevOps)
cucumber.js          Cucumber config (feature paths and require globs)
.env.example         Template for local configuration
```

### Adding a scenario

1. Add the scenario to the relevant `.feature` file. Reuse existing steps where possible, and tag
   it with its suite's tag (for example `@orchestrator`) so the matching npm script picks it up.
2. Implement any new steps in `step-definitions/`.
3. Run `npm run test:validate` to confirm every step binds, then run the suite.
