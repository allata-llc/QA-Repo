@integration @cope @live @gateway
Feature: Cope pipeline end-to-end through the gateway
  Submit a property request to the Cope gateway (dev), then poll the returned status URL
  until the orchestration completes. Mirrors the manual gateway flow used on dev and prod.

  Background:
    Given the Cope gateway integration is configured

  @headless @batch
  Scenario: Submit four workbook addresses and report successful, unmatched and failed counts
    When I submit these addresses from the cope results workbooks through the cope gateway:
      | address                                         | outcome    | reason                  |
      | 75 BROAD STREET                                 | successful |                         |
      | 1380 5TH AVENUE                                 | unmatched  | not_found               |
      | 610 EAST 168TH STREET                           | unmatched  | address_mismatch        |
      | 610 East Church St AKA 610 E. Bald Eagle Street | failed     | UnParseableAddressError |
    Then the cope orchestration completes within 180 seconds
    And the cope results are classified as successful, unmatched or failed
    And each address is reported with its expected outcome and reason
    And the cope results report 1 successful, 2 unmatched and 1 failed
