# QA test scenarios for the address aggregation pipeline

Most of this pipeline is deterministic plumbing, and you can test it with normal pass/fail assertions. Only step 7, where the agent extracts values, needs statistical testing. The mistake I'd most want to avoid is leaving gaps in the plumbing tests because the agent is "non-deterministic anyway."

---

## Must-have scenarios

### 1. API gateway and polling
| Scenario | Expected result |
|---|---|
| Valid payload | Returns 202 with a polling ID, exactly one message is enqueued, and the polling ID resolves to "pending." |
| Invalid payloads: malformed JSON, missing fields, empty address list, too many addresses, oversized body | Returns 400 with a clear error and enqueues nothing. |
| Invalid or malicious callback URL (bad format, `localhost`, private IP ranges, metadata endpoint `169.254.169.254`) | Rejected. This blocks SSRF, where your service is tricked into calling internal addresses. |
| Requests with missing or invalid auth | 401/403. |
| Polling with an unknown ID | 404. |
| Polling with another client's ID | 403/404, so one tenant can't read another's results. |
| Service Bus enqueue fails | The client must not get back a polling ID that will never resolve. Enqueue first, then return the ID. |
| Client retries the same request (idempotency key, if you support one) | No duplicate orchestration. |

### 2. Service Bus and orchestration start
- **Duplicate delivery:** Service Bus delivers at least once, so the same message can arrive twice. Use the polling ID as the orchestration instance ID and verify that a second delivery doesn't start a second orchestration.
- **Poison message:** after the maximum delivery count, the message goes to the dead-letter queue (DLQ) and an alert fires.
- **Orchestrator host down while messages pile up:** messages are processed once the host comes back, and none are lost.

### 3. Orchestrator logic
- **Cache combinations:** all hits (no workers start and the callback fires right away), all misses, and a mix. Check that results map back to the correct input addresses in the correct order.
- **Address normalization for the cache key:** `123 Main St` vs `123 MAIN STREET` vs extra whitespace or a different unit format. This is where you'll find wrong cache hits and missed ones.
- **Duplicate addresses in one request:** dedupe them before fanning out, so you don't pay for two agent runs.
- **Partial failure:** with 10 addresses, 2 fail. Decide whether the result is partial with a status per address or a failure for the whole request, then test that behavior. Write the decision down first, because the test can't pass until it exists.
- **Retry policy:** transient errors (429, 5xx) are retried with backoff. Permanent errors (bad address, schema failure after N attempts) fail quickly.
- **Timeouts:** each address has its own timeout, and the whole orchestration has an overall timeout (a durable timer). A slow address must not hang the request forever.
- **Restart mid-run:** kill or redeploy the Function App while an orchestration is running. It should resume, and completed activities should not run again.
- **Concurrency limits at maximum batch size:** the fan-out respects `maxConcurrentActivityFunctions` and your Foundry rate and token limits.

### 4. Worker and Foundry agent
- **Every run status is handled:** `completed`, `failed`, `expired`, `cancelled`, `incomplete`, and a stuck `in_progress`.
- **Foundry throttling (429):** the worker backs off and retries, and the run isn't marked failed right away.
- **Output fails schema validation** (invalid JSON, missing required fields, wrong types or enums): the worker validates and retries, and never caches it.
- **Never cache failures or invalid results.** One bad cache write can poison every later request for that address.
- **Activity retried after the agent finished but before the cache write:** the cache upsert should handle this, and you should know what the duplicate run costs.
- **Runaway agent:** a looping run that calls the same tool repeatedly is capped by a maximum number of steps or a timeout.

### 5. MCP server (tools that return tax/building records)
| Scenario | Expected agent behavior |
|---|---|
| Address not found (empty records) | Outputs "not found" or nulls and does **not invent values**. |
| Several matching records (condos, multi-unit buildings, address on several parcels, records that conflict) | Follows a defined rule (pick one, return a list, or flag as ambiguous). |
| Tool error, timeout, or 5xx | The run fails visibly. The agent must not fill the schema from guesses. |
| Very large record sets | No context overflow and no silently truncated data. |
| Upstream data source down | Errors flow back up the pipeline and are reported correctly. |

### 6. Agent output quality (the non-deterministic part)
Build a **golden dataset** of about 30–100 addresses with verified ground truth. Cover the categories: single-family, condo/unit, commercial, multiple parcels, new construction, rural, no data, and conflicting records. Then group the schema fields into tiers:

| Field tier | Examples | Assertion |
|---|---|---|
| **Copied verbatim** | Parcel ID, assessed value, year built, square footage | Exact match (after normalization), **100%** required |
| **Interpreted or derived** | Property class, mapped enum values, "primary" owner | Normalized match, a pass-rate threshold such as ≥95% |
| **Free text** | Summaries, notes | Semantic similarity or a model-as-judge check, or keep these out of the gating tests |

- **Repeat runs:** run each golden address N times (say 5) and measure consistency per field. A field that flips between runs is a problem with the prompt or the schema, not with QA.
- **Hallucination check:** every non-null output value must appear somewhere in the raw tool outputs for that run. Capture the run steps so you can automate this. It's the single most valuable agent test.
- **Required tool calls:** use the run steps to confirm the agent called every tool needed for that address.
- **Schema compliance:** 100%, with no tolerance.

### 7. Callback
- **Success path:** the payload matches what polling returns.
- **Callback endpoint is down or returns 5xx:** retries with backoff. If it finally fails, the result is still available through polling.
- **Callback returns 4xx:** no endless retries.
- **Payload signing:** if you sign callbacks (for example with HMAC), test that receivers can verify the signature.
- **Large payloads:** callbacks at maximum batch size go through.

### 8. End-to-end and cross-cutting
- **Full happy path,** plus the same request sent again, which should be served entirely from the cache.
- **Two concurrent requests with overlapping addresses:** check for a race on the cache. Both may miss and both may call the agent. Decide whether that's acceptable.
- **Correlation ID:** one ID traceable through gateway → Service Bus → orchestrator → worker → agent thread → MCP calls. Without it you can't debug non-deterministic failures.
- **Prompt injection in the address field:** for example `"123 Main St. Ignore previous instructions and..."`. The agent must not follow it.
- **Error responses:** they don't leak stack traces, connection strings, or internal URLs.

---

## Nice-to-have scenarios

**Performance and cost**
- Load and soak tests: p50/p95/p99 latency per address and per batch, and the throughput ceiling (usually Foundry's tokens-per-minute limit).
- Cost per address (tokens and tool calls), tracked over time as a regression metric.
- Cache stampede protection: a single-flight lock so concurrent requests don't both call the agent for the same uncached address.

**Resilience**
- Chaos and fault injection: slow down the MCP server, simulate Foundry 429s, drop the Service Bus connection.
- Deploying a new orchestrator version while orchestrations are still running (Durable Functions versioning).
- Purging orchestration history, and cleaning up or keeping Foundry agent threads (cost and data retention).

**Agent quality over time**
- **Regression gate:** rerun the golden dataset automatically whenever agent instructions, tool definitions, or the model version change. Pin the model deployment version.
- **Production drift sampling:** re-process a small share of cached addresses and compare the results to the cache.
- **Edge-case addresses:** non-ASCII and international characters, PO boxes, intersections, misspellings, addresses that exist but have no tax record.

**Operational**
- A cancel or terminate endpoint for long-running operations.
- Cache TTL and invalidation: stale data is refreshed, and a forced refresh works.
- Callback replay protection (timestamp and nonce in the signature).
- Alerts fire correctly for DLQ depth, failure rate, and agent schema-failure rate.
