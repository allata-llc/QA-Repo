@integration @cope @callback
Feature: Cope callback failures
  A failing callback endpoint must not lose the result: it stays available through polling.
  Callback retries and backoff cannot be observed here because the callback target is a public
  echo service (httpbin.org), not a receiver the tests can inspect.

  Background:
    Given the Cope gateway integration is configured

  @callback-5xx
  Scenario Outline: A callback endpoint that fails still leaves the result available through polling
    When I submit the master-file address "<address>" with callback URL "<callbackUrl>" and wait for the results
    Then the orchestration completes and the result is returned through polling

    Examples:
      | address               | callbackUrl                    |
      | 211 EAST 203RD STREET | https://httpbin.org/status/500 |
      | 75 BROAD STREET       | https://httpbin.org/status/503 |

  @callback-4xx
  Scenario Outline: A callback endpoint that rejects the request does not break the orchestration
    When I submit the master-file address "<address>" with callback URL "<callbackUrl>" and wait for the results
    Then the orchestration completes and the result is returned through polling

    Examples:
      | address               | callbackUrl                    |
      | 345 EDGECOMBE AVENUE  | https://httpbin.org/status/400 |
      | 610 EAST 168TH STREET | https://httpbin.org/status/404 |
