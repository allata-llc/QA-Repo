@integration @cope @live @gateway
Feature: Cope pipeline end-to-end through the gateway
  Submit a property request to the Cope gateway (dev), then poll the returned status URL
  until the orchestration completes. Mirrors the manual gateway flow used on dev and prod.

  Background:
    Given the Cope gateway integration is configured

  @headless
  Scenario: Submit a property request through the gateway and poll until completed
    When I submit a property request through the cope gateway with client reference "caf-prospect-ci-headless", address line1 "4529 Winona Ct", city "Denver", state "CO", zip code "80222" and county "Denver"
    Then the cope orchestration completes within 900 seconds
    And the cope orchestration reports 1 succeeded and 0 failed

  @headless @batch
  Scenario: Submit five master-file addresses and report successful, unmatched and failed counts
    When I submit these addresses from the master address file through the cope gateway:
      | address                                         | outcome    | reason                  |
      | 211 EAST 203RD STREET                           | successful |                         |
      | 75 BROAD STREET                                 | successful |                         |
      | 1380 5TH AVENUE                                 | unmatched  | not_found               |
      | 610 EAST 168TH STREET                           | unmatched  | address_mismatch        |
      | 610 East Church St AKA 610 E. Bald Eagle Street | failed     | UnParseableAddressError |
    Then the cope orchestration completes within 900 seconds
    And the cope results are classified as successful, unmatched or failed
    And each address is reported with its expected outcome and reason
    And the cope results report 2 successful, 2 unmatched and 1 failed
