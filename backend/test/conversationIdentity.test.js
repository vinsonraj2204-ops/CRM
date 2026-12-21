import assert from "node:assert/strict";
import test from "node:test";
import { findConversationIdentity, stableConversationId } from "../src/services/conversationIdentity.js";

test("resolves live-chat and Telegram identities to their CRM conversation", () => {
  const telegramExternalId = "telegram-chat-id";
  const telegramConversationId = stableConversationId("telegram", telegramExternalId);
  const identities = [
    { channel: "live_chat", external_id: "live-chat-conversation-id" },
    { channel: "telegram", external_id: telegramExternalId },
    { channel: "live_chat", external_id: "another-conversation-id" },
  ];

  assert.deepEqual(
    findConversationIdentity("live-chat-conversation-id", identities),
    identities[0],
  );
  assert.deepEqual(
    findConversationIdentity(telegramConversationId, identities),
    identities[1],
  );
  assert.equal(findConversationIdentity("unmatched-conversation-id", identities), null);
});
