import assert from "node:assert/strict";
import test from "node:test";
import { formatFieldLabel, formatJsonForDisplay, isStructuredDetailsUnavailable, parseJsonSafely } from "./readable-data.ts";

test("formats JSON strings into mapped labels and Indian currency", () => {
  const result = formatJsonForDisplay('{"budget":"50 Lakhs","location":"Porur","bedrooms":"3 BHK","propertyType":"Apartment"}');
  assert.equal(result.type, "object");
  assert.deepEqual(result.fields.map(({ label }) => label), [
    "Budget",
    "Location",
    "Bedrooms",
    "Property Type",
  ]);
  assert.equal(result.fields[0].value.text, "₹50 Lakhs");
  const customer = formatJsonForDisplay('{"name":"Vinson","phone":"9876543210","status":"Interested","source":"AI Agent"}');
  assert.deepEqual(customer.fields.map(({ label }) => label), [
    "Customer Name",
    "Phone",
    "Lead Status",
    "Lead Source",
  ]);
});

test("formats nested objects, arrays, booleans and dates recursively", () => {
  const result = formatJsonForDisplay({
    customer_name: "Vinson",
    preferences: { property_type: "Apartment", preferred_location: "Porur" },
    amenities: ["Parking", "Lift"],
    site_visit_date: "2026-01-03",
    verified: true,
  });
  assert.equal(result.type, "object");
  assert.equal(result.fields[1].value.type, "object");
  assert.equal(result.fields[2].value.type, "array");
  assert.equal(result.fields[3].value.text, "3 Jan 2026");
  assert.equal(result.fields[4].value.text, "Yes");
});

test("formats structured JSON embedded in AI prose and safely replaces malformed fragments", () => {
  const result = formatJsonForDisplay('Matching property: {"property_type":"Apartment","budget":"50 Lakhs"}');
  assert.equal(result.type, "mixed");
  assert.equal(result.items[0].text, "Matching property: ");
  assert.equal(result.items[1].type, "object");
  assert.equal(result.items[1].fields[1].value.text, "₹50 Lakhs");

  const malformed = formatJsonForDisplay('Customer details: {"budget": }');
  assert.equal(malformed.type, "mixed");
  assert.equal(malformed.items[1].text, "Structured details are unavailable.");
  assert.equal(formatJsonForDisplay('Details: {"budget":').items[1].text, "Structured details are unavailable.");
});

test("handles empty and malformed inputs without exposing raw structured text", () => {
  assert.equal(formatJsonForDisplay(null).text, "Not provided");
  assert.equal(formatJsonForDisplay('{"budget":').text, "Structured details are unavailable.");
  assert.equal(parseJsonSafely("[not json]").malformed, true);
  assert.equal(formatJsonForDisplay("Customer requested a call back").text, "Customer requested a call back");
  assert.deepEqual(formatJsonForDisplay({ missing: null, blank: "", available: "Porur" }).fields.map(({ label }) => label), ["Available"]);
});

test("identifies standalone structured-data warnings without hiding ordinary content", () => {
  assert.equal(isStructuredDetailsUnavailable('{"budget":'), true);
  assert.equal(isStructuredDetailsUnavailable("Structured details are unavailable."), true);
  assert.equal(isStructuredDetailsUnavailable("Customer requested a call back"), false);
});

test("formats technical labels and numeric currency values", () => {
  assert.equal(formatFieldLabel("property_type"), "Property Type");
  assert.equal(formatFieldLabel("site_visit_date"), "Site Visit Date");
  assert.match(formatJsonForDisplay({ budget: 5000000 }).fields[0].value.text, /^₹/);
});
