import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-crm-integration-token-that-is-at-least-thirty-two-characters";
process.env.MAIL_WEBHOOK_URL = "";
process.env.MAIL_WEBHOOK_SECRET = "";
process.env.HAVEN_LOGO_URL ||= "https://haven.example.test/assets/haven-logo.png";

const { submitSiteVisitConfirmationEmail } = await import("../src/services/channelService.js");
const {
  patchSiteVisit,
  postSiteVisit,
  postSiteVisitEmailRetry,
} = await import("../src/controllers/siteVisitController.js");
const { getSiteVisitEmailDetails } = await import("../src/services/siteVisitService.js");

function fakeDatabase() {
  const statements = [];
  return {
    statements,
    async query(statement, values = []) {
      statements.push({ statement, values });
      if (statement.includes("email_status = 'Submitting'")) return { rowCount: 1, rows: [{ id: values[0] }] };
      return { rowCount: 1, rows: [] };
    },
  };
}

const visit = {
  id: "c07b7fda-6652-4c4a-9c7d-41c07912e7b0",
  lead: { customer_name: "Asha Kumar", email: "asha@example.com" },
  property: { name: "Porur Garden Villa", location: "Porur" },
  starts_at: "2030-12-20T04:30:00.000Z",
  customer_location: "At the property",
  reference: "SCX-C07B7FDA66524C4A9C7D",
};

test("a newly saved CRM site visit submits one confirmation email without undoing the booking", async () => {
  const calls = [];
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; },
  };
  await postSiteVisit({
    body: { customer_name: "Asha Kumar" },
    auth: { user: { id: "employee-id" } },
  }, response, {
    database: {},
    createVisit: async (_body, options) => {
      calls.push("persist");
      assert.equal(options.actorId, "employee-id");
      return { ...visit, lead_id: "lead-id", bookingAccessToken: "private-token" };
    },
    dispatchNotifications: async () => {
      calls.push("notify");
      throw new Error("Telegram is temporarily unavailable.");
    },
    getVisit: async () => {
      calls.push("read");
      return visit;
    },
    submitEmail: async () => {
      calls.push("email");
      return { status: "Failed", submittedAt: null };
    },
  });

  assert.deepEqual(calls, ["persist", "notify", "read", "email"]);
  assert.equal(response.statusCode, 201);
  assert.equal(response.body.data.emailCommunication.status, "Failed");
  assert.equal(response.body.data.bookingAccessToken, undefined);
});

test("a duplicate CRM site visit does not submit a duplicate confirmation email", async () => {
  let submitCount = 0;
  const response = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; },
  };
  await postSiteVisit({
    body: {},
    auth: { user: { id: "employee-id" } },
  }, response, {
    database: {},
    createVisit: async () => ({ ...visit, duplicate: true }),
    getVisit: async () => visit,
    submitEmail: async () => { submitCount += 1; return { status: "Submitted" }; },
  });

  assert.equal(response.statusCode, 200);
  assert.equal(submitCount, 0);
  assert.equal(response.body.data.emailCommunication, undefined);
});

test("booking email is reported submitted only when SMTP accepts its recipient", async () => {
  const database = fakeDatabase();
  const emailVisit = { ...visit, customer_location: "<script>" };
  let transportOptions;
  let email;
  const result = await submitSiteVisitConfirmationEmail(emailVisit, {
    database,
    smtp: {
      host: "smtp.example.com",
      port: 587,
      secure: false,
      requireTLS: true,
      user: "agent",
      password: "secret",
      from: "team@example.com",
      bookingFrom: { name: "HAVEN Real Estate", address: "team@example.com" },
    },
    createTransport(options) {
      transportOptions = options;
      return {
        async verify() {},
        async sendMail(message) {
          email = message;
          return { accepted: ["asha@example.com"] };
        },
      };
    },
  });

  assert.equal(result.status, "Submitted");
  assert.ok(result.submittedAt);
  assert.equal(email.to, "asha@example.com");
  assert.deepEqual(email.from, { name: "HAVEN Real Estate", address: "team@example.com" });
  assert.match(email.subject, /^HAVEN Real Estate/);
  assert.match(email.text, /Asia\/Kolkata/);
  assert.match(email.text, /Porur Garden Villa/);
  assert.match(email.text, /Asha Kumar/);
  assert.match(email.text, /SCX-C07B7FDA66524C4A9C7D/);
  assert.match(email.html, /src="https:\/\/haven\.example\.test\/assets\/haven-logo\.png"/);
  assert.match(email.html, /HAVEN Real Estate/);
  assert.doesNotMatch(email.html, /SHINECOREX|HAVEN AI Agent/);
  assert.match(email.html, /Porur Garden Villa/);
  assert.match(email.html, /&lt;script&gt;/, "HTML content is escaped");
  assert.equal(transportOptions.requireTLS, true);
  assert.equal(transportOptions.connectionTimeout, 5000);
  assert.equal(transportOptions.greetingTimeout, 5000);
  assert.equal(transportOptions.socketTimeout, 8000);
  assert.ok(database.statements.some(({ statement }) => statement.includes("email_status = 'Submitted'")));
});

test("booking confirmation uses SMTP and records submitted only after acceptance", async () => {
  const database = fakeDatabase();
  let transportOptions;
  let sentMessage;
  let verificationCount = 0;
  const result = await submitSiteVisitConfirmationEmail(visit, {
    database,
    smtp: {
      host: "smtp.example.com",
      port: 465,
      secure: true,
      requireTLS: false,
      user: "smtp-user",
      password: "smtp-password",
      from: "ShinecoreX <crm@example.com>",
    },
    createTransport(options) {
      transportOptions = options;
      return {
        async verify() { verificationCount += 1; },
        async sendMail(message) {
          sentMessage = message;
          return { accepted: [visit.lead.email] };
        },
      };
    },
  });

  assert.equal(result.status, "Submitted");
  assert.equal(verificationCount, 1);
  assert.equal(transportOptions.port, 465);
  assert.equal(transportOptions.secure, true);
  assert.equal(transportOptions.requireTLS, false);
  assert.equal(sentMessage.to, visit.lead.email);
  assert.equal(sentMessage.from, "ShinecoreX <crm@example.com>");
  assert.match(sentMessage.html, /Porur Garden Villa/);
  assert.ok(database.statements.some(({ statement }) => statement.includes("email_status = 'Submitted'")));
});

test("booking email rejection is persisted as failed", async () => {
  const database = fakeDatabase();
  const result = await submitSiteVisitConfirmationEmail(visit, {
    database,
    smtp: { host: "smtp.example.com", port: 587, secure: false, requireTLS: true, user: "agent", password: "secret", from: "team@example.com" },
    createTransport() {
      return { async verify() {}, async sendMail() { return { accepted: [] }; } };
    },
  });

  assert.deepEqual(result, { status: "Failed", submittedAt: null });
  assert.ok(database.statements.some(({ statement }) => statement.includes("email_status = 'Failed'")));
});

test("missing CRM SMTP configuration is logged safely and reported as not configured", async () => {
  const database = fakeDatabase();
  const originalError = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    const result = await submitSiteVisitConfirmationEmail(visit, { database, smtp: null });
    assert.deepEqual(result, { status: "Not configured", submittedAt: null });
  } finally {
    console.error = originalError;
  }

  assert.match(JSON.stringify(logs), /SMTP_NOT_CONFIGURED/);
  assert.doesNotMatch(JSON.stringify(logs), /smtp-password|asha@example\.com/);
  assert.ok(database.statements.some(({ statement }) => statement.includes("email_status = 'Not configured'")));
});

test("booking email transport setup failures are persisted as failed", async () => {
  const database = fakeDatabase();
  const result = await submitSiteVisitConfirmationEmail(visit, {
    database,
    smtp: { host: "smtp.example.com", port: 587, secure: false, requireTLS: true, user: "agent", password: "secret", from: "team@example.com" },
    createTransport() { throw new Error("transport setup failed"); },
  });

  test("a confirmed booking email says the visit is confirmed", async () => {
    const database = fakeDatabase();
    let sentMessage;
    await submitSiteVisitConfirmationEmail({ ...visit, status: "Confirmed" }, {
      database,
      smtp: { host: "smtp.example.com", port: 587, secure: false, requireTLS: true, user: "agent", password: "secret", from: "team@example.com" },
      createTransport() {
        return {
          async verify() {},
          async sendMail(message) {
            sentMessage = message;
            return { accepted: ["asha@example.com"] };
          },
        };
      },
    });

    assert.match(sentMessage.subject, /Site visit confirmed/);
    assert.match(sentMessage.text, /Your property visit has been confirmed/);
  });

  test("confirming a CRM booking dispatches Telegram and email notifications", async () => {
    const calls = [];
    const response = { json(body) { this.body = body; } };
    await patchSiteVisit({
      params: { id: visit.id },
      body: { status: "Confirmed" },
      auth: { user: { id: "admin" } },
    }, response, {
      database: {},
      updateVisit: async () => ({ id: visit.id, lead_id: "lead-id", status: "Confirmed" }),
      dispatchNotifications: async () => { calls.push("telegram"); },
      getVisit: async () => ({ ...visit, status: "Confirmed" }),
      submitEmail: async () => {
        calls.push("email");
        return { status: "Submitted", submittedAt: "2030-01-02T10:00:00.000Z" };
      },
    });

    assert.deepEqual(calls, ["telegram", "email"]);
    assert.equal(response.body.data.emailCommunication.status, "Submitted");
  });

  test("a Telegram delivery failure does not prevent the confirmation email", async () => {
    const calls = [];
    const response = { json(body) { this.body = body; } };
    const originalError = console.error;
    console.error = () => {};
    try {
      await patchSiteVisit({
        params: { id: visit.id },
        body: { status: "Confirmed" },
        auth: { user: { id: "admin" } },
      }, response, {
        database: {},
        updateVisit: async () => ({ id: visit.id, lead_id: "lead-id", status: "Confirmed" }),
        dispatchNotifications: async () => {
          calls.push("telegram");
          throw new Error("Telegram is unavailable.");
        },
        getVisit: async () => ({ ...visit, status: "Confirmed" }),
        submitEmail: async () => {
          calls.push("email");
          return { status: "Submitted", submittedAt: "2030-01-02T10:00:00.000Z" };
        },
      });
    } finally {
      console.error = originalError;
    }

    assert.deepEqual(calls, ["telegram", "email"]);
    assert.equal(response.body.data.emailCommunication.status, "Submitted");
  });

  assert.deepEqual(result, { status: "Failed", submittedAt: null });
  assert.ok(database.statements.some(({ statement }) => statement.includes("email_status = 'Failed'")));
});

test("a previously submitted booking email is not sent again", async () => {
  const database = {
    async query(statement) {
      if (statement.includes("email_status IN ('Not submitted', 'Failed', 'Not configured')")) {
        return { rowCount: 0, rows: [] };
      }
      return {
        rowCount: 1,
        rows: [{ email_status: "Submitted", email_submitted_at: "2030-01-02T10:00:00.000Z" }],
      };
    },
  };
  let sendCount = 0;
  const result = await submitSiteVisitConfirmationEmail(visit, {
    database,
    smtp: { host: "smtp.example.com", port: 587, secure: false, requireTLS: true, user: "agent", password: "secret", from: "team@example.com" },
    createTransport() {
      return { async verify() {}, async sendMail() { sendCount += 1; return { accepted: ["asha@example.com"] }; } };
    },
  });

  assert.deepEqual(result, { status: "Submitted", submittedAt: "2030-01-02T10:00:00.000Z" });
  assert.equal(sendCount, 0);
});

test("site-visit email retry is limited to an administrator or assigned employee", async () => {
  const retryVisit = {
    ...visit,
    assigned_to: "assigned-employee",
    email_status: "Failed",
  };
  let submitCount = 0;
  const dependencies = {
    database: {},
    smtp: {},
    getVisit: async () => retryVisit,
    submitEmail: async () => {
      submitCount += 1;
      return { status: "Submitted", submittedAt: "2030-01-02T10:00:00.000Z" };
    },
  };
  const response = {
    json(body) { this.body = body; },
  };

  await assert.rejects(
    () => postSiteVisitEmailRetry({
      params: { id: visit.id },
      auth: { user: { id: "another-employee", role: "employee" } },
    }, response, dependencies),
    (error) => error.code === "EMAIL_RETRY_FORBIDDEN" && error.status === 403,
  );
  assert.equal(submitCount, 0);

  await postSiteVisitEmailRetry({
    params: { id: visit.id },
    auth: { user: { id: "assigned-employee", role: "employee" } },
  }, response, dependencies);
  assert.equal(response.body.data.status, "Submitted");
  await postSiteVisitEmailRetry({
    params: { id: visit.id },
    auth: { user: { id: "another-employee", role: "admin" } },
  }, response, dependencies);
  assert.equal(submitCount, 2);
});

test("only unsent confirmation emails can be retried", async () => {
  const response = { json() {} };
  await assert.rejects(
    () => postSiteVisitEmailRetry({
      params: { id: visit.id },
      auth: { user: { id: "admin", role: "admin" } },
    }, response, {
      getVisit: async () => ({ ...visit, email_status: "Submitted" }),
      submitEmail: async () => assert.fail("A sent email must not be retried."),
    }),
    (error) => error.code === "EMAIL_NOT_RETRYABLE" && error.status === 409,
  );
});

test("site-visit email details are resolved from persisted CRM records", async () => {
  const database = {
    async query(statement, values) {
      assert.match(statement, /email_status/);
      assert.deepEqual(values, [visit.id]);
      return {
        rowCount: 1,
        rows: [{
          ...visit,
          lead_id: "lead-id",
          property_id: null,
          source_property_id: "LOCAL-1",
          property_snapshot: { property_name: "Porur Garden Villa", location: "Porur, Chennai" },
          property_name: "Porur Garden Villa",
          property_location: "Porur, Chennai",
          property_city: "",
          assigned_to: "assigned-employee",
          email_status: "Failed",
          email_submitted_at: null,
          customer_name: "Asha Kumar",
          phone: "+91 98765 43210",
          email: "asha@example.com",
        }],
      };
    },
  };
  const result = await getSiteVisitEmailDetails(visit.id, database);

  assert.equal(result.lead.email, "asha@example.com");
  assert.equal(result.property.name, "Porur Garden Villa");
  assert.equal(result.email_status, "Failed");
  assert.equal(result.assigned_to, "assigned-employee");
});
