import assert from "node:assert/strict";
import { test } from "node:test";

process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const { pool } = await import("../src/db/pool.js");
const { stableConversationId } = await import("../src/services/conversationIdentity.js");
const {
  getIntegrationSiteVisits,
  isTelegramSiteVisitAccessible,
} = await import("../src/controllers/siteVisitController.js");

const leadId = "2c6e8f4e-4d7f-4ae4-8e95-7c31bc1d2301";
const customerId = "65c149cf-7720-4b3d-a64c-4a80fab5f39c";
const telegramChatId = "test-telegram-chat";
const conversationId = stableConversationId("telegram", telegramChatId);

test("verified Telegram identity can list visits from every lead for its CRM customer", async () => {
  const originalQuery = pool.query;
  const calls = [];
  const aiVisit = { id: "ai-visit", source: "AI Agent" };
  pool.query = async (statement, values = []) => {
    calls.push({ statement, values });
    if (statement.includes("FROM conversations")) {
      return {
        rowCount: 1,
        rows: [{ lead_id: leadId, customer_id: customerId, channel: "telegram" }],
      };
    }
    if (statement.includes("FROM lead_identities")) {
      return {
        rowCount: 1,
        rows: [{ external_id: telegramChatId, metadata: { verified: true } }],
      };
    }
    if (statement.includes("FROM site_visits v")) {
      return { rowCount: 1, rows: [aiVisit] };
    }
    throw new Error("Unexpected query.");
  };

  try {
    let responseBody;
    await getIntegrationSiteVisits(
      { params: { id: conversationId } },
      { json(value) { responseBody = value; } },
    );

    const visitQuery = calls.find(({ statement }) => statement.includes("FROM site_visits v"));
    assert.deepEqual(visitQuery.values, [leadId, conversationId, true, customerId]);
    assert.match(visitQuery.statement, /l\.customer_id = \$4::uuid/);
    assert.match(visitQuery.statement, /LEFT JOIN customers customer ON customer\.id = l\.customer_id/);
    assert.match(visitQuery.statement, /customer\.full_name/);
    assert.match(visitQuery.statement, /customer\.phone_normalized/);
    assert.deepEqual(responseBody.data.site_visits, [aiVisit]);
  } finally {
    pool.query = originalQuery;
  }
});

test("unverified Telegram identity cannot access another lead's CRM bookings", () => {
  const visit = {
    lead_id: "another-lead",
    customer_id: customerId,
    source: "AI Agent",
    conversation_id: null,
  };

  assert.equal(isTelegramSiteVisitAccessible({
    conversationLeadId: leadId,
    conversationCustomerId: customerId,
    conversationId,
    identityVerified: false,
    visit,
  }), false);
  assert.equal(isTelegramSiteVisitAccessible({
    conversationLeadId: leadId,
    conversationCustomerId: customerId,
    conversationId,
    identityVerified: true,
    visit,
  }), true);
  assert.equal(isTelegramSiteVisitAccessible({
    conversationLeadId: leadId,
    conversationCustomerId: customerId,
    conversationId,
    identityVerified: true,
    visit: { ...visit, customer_id: "another-customer" },
  }), false);
});
