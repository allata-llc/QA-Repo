@integration @cope @orchestrator
Feature: Cope orchestrator logic
  Black-box checks of the orchestrator through the gateway, from docs/test_cases.md section 3
  (cache and normalization, duplicates, ordering, partial failure and fail-fast on permanent errors).

  Background:
    Given the Cope gateway integration is configured

  @cache
  Scenario: The same address submitted twice is served from the cache
    Given the address "75 BROAD STREET" has been processed by the gateway
    When I submit the address "75 BROAD STREET" again and wait for the results
    Then the result is served from the cache

  @cache @normalization
  Scenario Outline: Equivalent spellings of an address share one cache entry
    Given the address "75 BROAD STREET" has been processed by the gateway
    When I submit the address "<variant>" again and wait for the results
    Then the result is served from the cache
    And the result has the same canonical key as the original address

    Examples:
      | variant            |
      | 75 Broad St        |
      | 75  BROAD   STREET |
      | 75 broad street    |

  @cache-combinations
  Scenario: Addresses that were never submitted before all miss the cache
    When I submit 3 addresses that have never been submitted before and wait for the results
    Then 3 results come back and none are served from the cache
    And the results map back to the submitted addresses in order

  @cache-combinations
  Scenario: A mix of cached and new addresses maps back to the right inputs
    Given the address "75 BROAD STREET" has been processed by the gateway
    When I submit a new address, the cached address "75 BROAD STREET" and another new address in that order and wait for the results
    Then only the middle result is served from the cache
    And the results map back to the submitted addresses in order

  @orchestration
  Scenario: Duplicate addresses in one request are all resolved
    When I submit "75 BROAD STREET" twice in one request and wait for the results
    Then no address failed and the duplicates resolve to one canonical key

  @orchestration
  Scenario: Results come back in the submitted order
    When I submit these addresses in order and wait for the results:
      | address                |
      | 345 EDGECOMBE AVENUE   |
      | 75 BROAD STREET        |
      | 211 EAST 203RD STREET  |
    Then the results are in the submitted order

  @partial-failure
  Scenario: One unparseable address among valid ones gives a partial status
    When I submit these addresses from the master address file through the cope gateway:
      | address                                         | outcome    | reason                  |
      | 211 EAST 203RD STREET                           | successful |                         |
      | 75 BROAD STREET                                 | successful |                         |
      | 610 East Church St AKA 610 E. Bald Eagle Street | failed     | UnParseableAddressError |
    Then the cope orchestration completes within 900 seconds
    And the cope results are classified as successful, unmatched or failed
    And each address is reported with its expected outcome and reason
    And the orchestration reports the overall status "partial"

  @fail-fast
  Scenario: A permanently bad address fails quickly instead of being retried
    When I submit these addresses from the master address file through the cope gateway:
      | address                                         | outcome | reason                  |
      | 610 East Church St AKA 610 E. Bald Eagle Street | failed  | UnParseableAddressError |
    Then the cope orchestration completes within 180 seconds
    And the cope results are classified as successful, unmatched or failed
    And each address is reported with its expected outcome and reason
