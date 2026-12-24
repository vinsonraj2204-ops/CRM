import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.HAVEN_LOGO_URL ||= "https://haven.example.test/assets/haven-logo.png";

const { pool } = await import("../src/db/pool.js");
const { stableConversationId } = await import("../src/services/conversationIdentity.js");
const { createEmailComposition } = await import("../src/services/communicationService.js");
const { sendChannelMessage } = await import("../src/services/channelService.js");
const { postEmailRetry } = await import("../src/controllers/communicationController.js");

test("email composition records the registered sender and queues an existing CRM contact", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM users")) {
        return { rowCount: 1, rows: [{
          id: "employee-1",
          display_name: "Daniel",
          role: "employee",
          profile_image_url: "/profiles/daniel.png",
        }] };
      }
      if (statement.includes("FROM leads WHERE id = $1")) {
        return { rowCount: 1, rows: [{
          lead_id: "lead-1",
          customer_id: "customer-1",
          customer_name: "Customer One",
          normalized_email: "customer@example.com",
        }] };
      }
      if (statement.includes("INSERT INTO conversations")) {
        return { rowCount: 1, rows: [{
          id: values[0],
          lead_id: values[1],
          customer_id: values[2],
          channel: "email",
          subject: values[3],
          email_address: values[4],
        }] };
      }
      if (statement.includes("INSERT INTO chat_messages")) {
        return { rowCount: 1, rows: [{
          id: "42",
          role: "employee",
          sender_id: values[2],
          sender_name: values[3],
          content: values[4],
          delivery_status: "queued",
          occurred_at: "2026-07-12T09:00:00.000Z",
          metadata: JSON.parse(values[5]),
        }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const database = { connect: async () => client };

  const result = await createEmailComposition({
    contact_type: "lead",
    contact_id: "lead-1",
    recipient_email: " Customer@Example.com ",
    subject: "Viewing details",
    content: "The property is available.",
  }, { id: "employee-1" }, { database });

  assert.equal(result.message.sender_name, "Daniel");
  assert.equal(result.message.sender_id, "employee-1");
  assert.equal(result.message.delivery_status, "queued");
  assert.equal(result.recipient, "customer@example.com");
  assert.equal(result.conversation.id, stableConversationId("email", "customer@example.com"));
  assert.equal(result.conversation.lead_id, "lead-1");
  assert.equal(result.conversation.customer_id, "customer-1");
  assert.equal(result.message.metadata.email.subject, "Viewing details");
  assert.ok(statements.some(({ statement }) => statement.includes("FOR SHARE")));
});

test("email composition links an existing CRM customer without a lead", async () => {
  const statements = [];
  let insertedConversation;
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM users")) {
        return { rowCount: 1, rows: [{ id: "admin-1", display_name: "Kim", role: "admin" }] };
      }
      if (statement.includes("FROM customers customer")) {
        return { rowCount: 1, rows: [{
          customer_id: "customer-2",
          lead_id: null,
          customer_name: "Customer Two",
          normalized_email: "customer.two@example.com",
        }] };
      }
      if (statement.includes("INSERT INTO conversations")) {
        insertedConversation = values;
        return { rowCount: 1, rows: [{
          id: values[0],
          lead_id: values[1],
          customer_id: values[2],
          channel: "email",
          subject: values[3],
          email_address: values[4],
        }] };
      }
      if (statement.includes("INSERT INTO chat_messages")) {
        return { rowCount: 1, rows: [{
          id: "43",
          role: "employee",
          sender_id: values[2],
          sender_name: values[3],
          content: values[4],
          delivery_status: "queued",
          occurred_at: "2026-07-12T09:00:00.000Z",
          metadata: JSON.parse(values[5]),
        }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const result = await createEmailComposition({
    contact_type: "customer",
    contact_id: "customer-2",
    recipient_email: "customer.two@example.com",
    subject: "Hello",
    content: "Message",
  }, { id: "admin-1" }, { database: { connect: async () => client } });

  assert.equal(result.conversation.lead_id, null);
  assert.equal(result.conversation.customer_id, "customer-2");
  assert.equal(insertedConversation[1], null);
  assert.equal(insertedConversation[2], "customer-2");
  assert.ok(statements.some(({ statement }) => statement === "COMMIT"));
});

test("email composition reuses a saved message for the same request ID", async () => {
  const statements = [];
  let insertCount = 0;
  const message = {
    id: "45",
    conversation_id: stableConversationId("email", "manual@example.com"),
    role: "employee",
    sender_id: "employee-1",
    sender_name: "Daniel",
    content: "A message",
    delivery_status: "queued",
    occurred_at: "2026-07-12T09:00:00.000Z",
    metadata: { email: { recipient: "manual@example.com", subject: "A question" } },
  };
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM users")) {
        return { rowCount: 1, rows: [{ id: "employee-1", display_name: "Daniel", role: "employee" }] };
      }
      if (statement.includes("FROM leads") || statement.includes("FROM customers")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("INSERT INTO conversations")) {
        return { rowCount: 1, rows: [{
          id: values[0],
          lead_id: values[1],
          customer_id: values[2],
          channel: "email",
          subject: values[3],
          email_address: values[4],
        }] };
      }
      if (statement.includes("INSERT INTO chat_messages")) {
        insertCount += 1;
        return insertCount === 1 ? { rowCount: 1, rows: [message] } : { rowCount: 0, rows: [] };
      }
      if (statement.includes("FROM chat_messages WHERE external_id = $1")) {
        return { rowCount: 1, rows: [message] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const input = {
    request_id: "f6221c5f-d4f4-4f46-a9fb-2a90b73f481d",
    recipient_email: "manual@example.com",
    subject: "A question",
    content: "A message",
  };
  const database = { connect: async () => client };
  const first = await createEmailComposition(input, { id: "employee-1" }, { database });
  const duplicate = await createEmailComposition(input, { id: "employee-1" }, { database });

  assert.equal(first.message.id, "45");
  assert.equal(duplicate.message.id, "45");
  assert.equal(insertCount, 2);
  assert.ok(statements.some(({ statement }) => statement.includes("ON CONFLICT (external_id) DO NOTHING")));
  assert.ok(statements.some(({ statement }) => statement.includes("FROM chat_messages WHERE external_id = $1")));
});

test("email composition rejects a recipient that does not match the selected CRM contact", async () => {
  const statements = [];
  const client = {
    async query(statement) {
      statements.push(statement);
      if (statement.includes("FROM users")) {
        return { rowCount: 1, rows: [{ id: "employee-1", display_name: "Daniel", role: "employee" }] };
      }
      if (statement.includes("FROM leads WHERE id = $1")) {
        return { rowCount: 1, rows: [{
          lead_id: "lead-1",
          customer_id: null,
          customer_name: "Customer One",
          normalized_email: "customer@example.com",
        }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  await assert.rejects(
    createEmailComposition({
      contact_type: "lead",
      contact_id: "lead-1",
      recipient_email: "other@example.com",
      subject: "Hello",
      content: "Message",
    }, { id: "employee-1" }, { database: { connect: async () => client } }),
    (error) => error.code === "EMAIL_CONTACT_ADDRESS_MISMATCH",
  );
  assert.equal(statements.some((statement) => statement.includes("INSERT INTO chat_messages")), false);
  assert.ok(statements.includes("ROLLBACK"));
});

test("manual email recipients create email-only history without fake CRM contacts", async () => {
  const statements = [];
  const client = {
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("FROM users")) {
        return { rowCount: 1, rows: [{ id: "employee-1", display_name: "Daniel", role: "employee" }] };
      }
      if (statement.includes("FROM leads") || statement.includes("FROM customers")) {
        return { rowCount: 0, rows: [] };
      }
      if (statement.includes("INSERT INTO conversations")) {
        return { rowCount: 1, rows: [{
          id: values[0],
          lead_id: values[1],
          customer_id: values[2],
          channel: "email",
          subject: values[3],
          email_address: values[4],
        }] };
      }
      if (statement.includes("INSERT INTO chat_messages")) {
        return { rowCount: 1, rows: [{
          id: "44",
          role: "employee",
          sender_id: values[2],
          sender_name: values[3],
          content: values[4],
          delivery_status: "queued",
          occurred_at: "2026-07-12T09:00:00.000Z",
          metadata: JSON.parse(values[5]),
        }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {},
  };
  const result = await createEmailComposition({
    recipient_email: "manual@example.com",
    subject: "A question",
    content: "A message",
  }, { id: "employee-1" }, { database: { connect: async () => client } });

  assert.equal(result.conversation.lead_id, null);
  assert.equal(result.conversation.customer_id, null);
  assert.equal(result.conversation.email_address, "manual@example.com");
  assert.equal(statements.some(({ statement }) => statement.startsWith("INSERT INTO leads")), false);
  assert.equal(statements.some(({ statement }) => statement.startsWith("INSERT INTO customers")), false);
});

test("email delivery uses mocked SMTP and records the recipient and exact subject", async () => {
  const originalQuery = pool.query;
  const statements = [];
  const mail = [];
  let transportOptions;
  pool.query = async (statement) => {
    statements.push(statement);
    if (statement.includes("SELECT delivery_status")) {
      return { rowCount: 1, rows: [{ delivery_status: "queued", channel: "email" }] };
    }
    if (statement.includes("SELECT c.channel, c.subject")) {
      return { rowCount: 1, rows: [{ channel: "email", subject: "Existing thread", email: "crm@example.com" }] };
    }
    return { rowCount: 1, rows: [] };
  };
  try {
    await sendChannelMessage("conversation-1", "42", "Email <body> & reply", {
      recipientEmail: "customer@example.com",
      emailSubject: "Viewing details",
      prefixReply: false,
      smtp: {
        host: "smtp.invalid",
        port: 587,
        secure: false,
        requireTLS: true,
        user: "test-user",
        password: "test-password",
        from: "CRM <crm@example.com>",
      },
      createTransport: (options) => {
        transportOptions = options;
        return {
          async verify() {},
          sendMail: async (message) => {
            mail.push(message);
            return { accepted: ["customer@example.com"] };
          },
        };
      },
    });

    assert.equal(mail.length, 1);
    assert.equal(mail[0].from, "CRM <crm@example.com>");
    assert.equal(mail[0].to, "customer@example.com");
    assert.equal(mail[0].subject, "Viewing details");
    assert.equal(mail[0].text, "Email <body> & reply");
    assert.match(mail[0].html, /src="https:\/\/haven\.example\.test\/assets\/haven-logo\.png"/);
    assert.match(mail[0].html, /Email &lt;body&gt; &amp; reply/);
    assert.ok(statements.some((statement) => statement.includes("delivery_status = 'sent'")));
    assert.equal(transportOptions.connectionTimeout, 5000);
    assert.equal(transportOptions.greetingTimeout, 5000);
    assert.equal(transportOptions.socketTimeout, 8000);
  } finally {
    pool.query = originalQuery;
  }
});

test("SMTP setup failures return a safe delivery error", async () => {
  const originalQuery = pool.query;
  pool.query = async (statement) => {
    if (statement.includes("SELECT delivery_status")) {
      return { rowCount: 1, rows: [{ delivery_status: "queued", channel: "email" }] };
    }
    if (statement.includes("SELECT c.channel, c.subject")) {
      return { rowCount: 1, rows: [{ channel: "email", email: "customer@example.com" }] };
    }
    return { rowCount: 1, rows: [] };
  };
  try {
    await assert.rejects(
      sendChannelMessage("conversation-1", "42", "Email body", {
        recipientEmail: "customer@example.com",
        smtp: {
          host: "smtp.invalid",
          port: 587,
          secure: false,
          requireTLS: true,
          user: "test-user",
          password: "test-password",
          from: "CRM <crm@example.com>",
        },
        createTransport() { throw new Error("private provider details"); },
      }),
      (error) => error.status === 502
        && error.code === "CHANNEL_DELIVERY_FAILED"
        && !error.message.includes("private provider details"),
    );
  } finally {
    pool.query = originalQuery;
  }
});

test("a concurrent email retry leaves the in-progress message state unchanged", async () => {
  const originalQuery = pool.query;
  const statements = [];
  let statusReads = 0;
  pool.query = async (statement) => {
    statements.push(statement);
    if (statement.includes("SELECT message.id::text, message.conversation_id")) {
      return { rowCount: 1, rows: [{
        id: "42",
        conversation_id: "email-conversation",
        role: "employee",
        sender_id: "employee-1",
        content: "Email body",
        delivery_status: "failed",
        metadata: { email: { recipient: "customer@example.com", subject: "Viewing details" } },
        channel: "email",
      }] };
    }
    if (statement.includes("SELECT delivery_status")) {
      statusReads += 1;
      return { rowCount: 1, rows: [{ delivery_status: statusReads === 1 ? "failed" : "sending", channel: "email" }] };
    }
    if (statement.includes("SELECT c.channel, c.subject")) {
      return { rowCount: 1, rows: [{ channel: "email", email: "customer@example.com" }] };
    }
    if (statement.includes("SET delivery_status = 'sending'")) return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [] };
  };
  try {
    await assert.rejects(
      postEmailRetry({
        params: { messageId: "42" },
        auth: { user: { id: "employee-1", role: "employee" } },
      }, { json() {} }),
      (error) => error.code === "EMAIL_DELIVERY_IN_PROGRESS",
    );
    assert.equal(statements.some((statement) => statement.includes("SET delivery_status = $2")), false);
  } finally {
    pool.query = originalQuery;
  }
});
