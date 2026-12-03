@integration @mcp
Feature: MCP server integration
  Validate the public-records MCP server: session setup, tool listing and the lookup tools.

  Background:
    Given the MCP server integration is configured

  Scenario: List available tools
    When I initialize an MCP session
    And I list the MCP tools
    Then the MCP tool list response is valid

  Scenario: A known NYC address returns tax lot and building records
    Given I initialize an MCP session
    When I call the MCP tool "new_york_city_public_records_lookup" with arguments:
      """
      {"address_line_1": "75 BROAD STREET", "city": "NEW YORK", "county": "New York", "state": "NY", "postal_code": "10004"}
      """
    Then the MCP tool result status is "success"
    And the MCP dataset "TAX_LOT" has at least 1 record
    And the MCP dataset "BUILDING_FOOTPRINT" has at least 1 record

  Scenario: An address that does not exist returns empty records and no invented data
    Given I initialize an MCP session
    When I call the MCP tool "new_york_city_public_records_lookup" with arguments:
      """
      {"address_line_1": "99999 NOWHERE STREET", "city": "NEW YORK", "county": "New York", "state": "NY", "postal_code": "10004"}
      """
    Then the MCP tool result status is "success"
    And every MCP dataset is empty without errors

  Scenario: A NJ address with no parcel record returns no values
    Given I initialize an MCP session
    When I call the MCP tool "new_jersey_public_records_lookup" with arguments:
      """
      {"address_line_1": "455 Meadow Lane", "city": "Carlstadt", "county": "Bergen", "state": "NJ", "postal_code": "07072"}
      """
    Then the MCP tool result status is "success"
    And every MCP dataset is empty without errors

  Scenario: A state with a dedicated tool is rejected by the generic tool
    Given I initialize an MCP session
    When I call the MCP tool "other_states_public_records_lookup" with arguments:
      """
      {"address_line_1": "75 BROAD STREET", "city": "NEW YORK", "county": "New York", "state": "NY", "postal_code": "10004"}
      """
    Then the MCP tool result status is "error"
    And the MCP tool result error code is "invalid_request" and not retryable

  Scenario: Missing required arguments are rejected
    Given I initialize an MCP session
    When I call the MCP tool "new_york_city_public_records_lookup" with arguments:
      """
      {"city": "NEW YORK"}
      """
    Then the MCP call is reported as a tool error

  Scenario: An unknown tool is rejected
    Given I initialize an MCP session
    When I call the MCP tool "no_such_tool" with arguments:
      """
      {}
      """
    Then the MCP call is reported as a tool error