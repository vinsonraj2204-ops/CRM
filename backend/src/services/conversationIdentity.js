import { createHash } from "node:crypto";

export function stableConversationId(channel, externalId) {
  const namespace = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");
  const digest = createHash("sha1")
    .update(namespace)
    .update(`haven:${channel}:${externalId}`)
    .digest();
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function findConversationIdentity(conversationId, identities) {
  return identities.find(({ channel, external_id }) =>
    external_id === conversationId || stableConversationId(channel, external_id) === conversationId,
  ) || null;
}
