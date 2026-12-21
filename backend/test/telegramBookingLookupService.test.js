import test from "node:test";
import assert from "node:assert/strict";
import { withTelegramVerificationLimits } from "./helpers/telegramVerificationLimitMock.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";

const {
  TELEGRAM_BOOKING_LOOKUP_NOT_FOUND,
  TELEGRAM_BOOKING_LOOKUP_REFERENCE_PROMPT,
  TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT,
  TELEGRAM_BOOKING_LOOKUP_WELCOME,
  advanceTelegramBookingLookup,
  startTelegramBookingLookup,
} = await import("../src/services/telegramBookingLookupService.js");

const now = new Date("2026-06-15T12:00:00.000Z");
const leadId = "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const customer = {
  lead_id: leadId,
  customer_name: "Rajesh Kumar",
  registered_phone: "+91 (987) 654-3210",
};

function databaseWith({
  candidates = [],
  selectedCustomers = candidates,
  bookings = [],
} = {}) {
  return withTelegramVerificationLimits({
    async query(statement, values = []) {
      if (statement.includes("AS booking_reference") && statement.includes("FROM site_visits v")) {
        return { rows: bookings };
      }
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return { rows: selectedCustomers };
      }
      if (statement.includes("FROM leads l")) {
        return { rows: candidates };
      }
      throw new Error("Unexpected booking lookup query.");
    },
  });
}

async function enterName(state, database, name = "Rajesh Kumar", fixedNow = now) {
  return advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: name,
    state,
    database,
    now: fixedNow,
  });
}

async function enterLastFour(
  state,
  database,
  lastFour = "3210",
  fixedNow = now,
  linkIdentity = async () => {},
) {
  return advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: lastFour,
    state,
    database,
    linkIdentity,
    now: fixedNow,
  });
}

async function enterBookingReference(state, database, reference, fixedNow = now) {
  return advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: reference,
    state,
    database,
    linkIdentity: async () => {},
    now: fixedNow,
  });
}

test("booking lookup starts with the dedicated prompt and excludes unmatched names", async () => {
  const started = startTelegramBookingLookup({}, now);
  assert.equal(started.reply, TELEGRAM_BOOKING_LOOKUP_WELCOME);
  assert.equal(started.state.pendingAction, "booking_lookup_name");

  const notFound = await enterName(started.state, databaseWith(), "Nobody");
  assert.equal(notFound.reply, TELEGRAM_BOOKING_LOOKUP_NOT_FOUND);
  assert.equal(notFound.state.pendingAction, "booking_lookup_name");
});

test("legacy booking selection without full-number proof restarts before querying CRM", async () => {
  let queryCount = 0;
  const result = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "1",
    state: {
      customerVerificationVersion: 2,
      pendingAction: "booking_lookup_select_booking",
      verifiedLeadId: leadId,
      verifiedUntil: new Date(now.getTime() + 60_000).toISOString(),
      bookingLookup: {
        selectedLeadId: leadId,
        bookingOptions: [{ propertyName: "Private property" }],
      },
    },
    database: {
      async query() {
        queryCount += 1;
        throw new Error("Legacy selection must not query private booking data.");
      },
    },
    now,
  });

  assert.equal(queryCount, 0);
  assert.equal(result.state.pendingAction, "booking_lookup_name");
  assert.equal(result.state.verifiedLeadId, null);
  assert.match(result.reply, /updated for your privacy/i);
});

test("duplicate name matches reveal no data until the registered suffix matches", async () => {
  const started = startTelegramBookingLookup({}, now);
  const result = await enterName(started.state, databaseWith({
    candidates: [
      { lead_id: leadId, customer_name: "Rajesh Kumar", registered_phone: "9876543210", hint_location: "Porur", hint_month: "Jun 2026" },
      { lead_id: "another-internal-id", customer_name: "Rajesh Kumar", registered_phone: "9876500000", hint_location: "Anna Nagar", hint_month: "May 2026" },
    ],
  }));
  assert.equal(result.state.pendingAction, "booking_lookup_verify");
  assert.equal(result.reply, TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT);
  assert.equal(result.state.bookingLookup.candidateLeadIds.length, 2);
  assert.doesNotMatch(result.reply, /Rajesh Kumar|Porur|Anna Nagar|98765|another-internal-id|76c4c6a9/);
  const suffix = await enterLastFour(result.state, databaseWith({
    candidates: [
      { lead_id: leadId, customer_name: "Rajesh Kumar", registered_phone: "9876543210" },
      { lead_id: "another-internal-id", customer_name: "Rajesh Kumar", registered_phone: "9876500000" },
    ],
    selectedCustomers: [
      { lead_id: leadId, registered_phone: "9876543210" },
      { lead_id: "another-internal-id", registered_phone: "9876500000" },
    ],
  }), "3210");
  assert.equal(suffix.state.pendingAction, "booking_lookup_done");
  assert.match(suffix.reply, /no bookings were found under your account/i);
  assert.doesNotMatch(suffix.reply, /Rajesh Kumar|Porur|Anna Nagar|98765|another-internal-id/i);
});

test("booking name search includes confirmed deal customer names without disclosing the match", async () => {
  let searchSql = "";
  const database = {
    async query(statement, values = []) {
      searchSql = statement;
      return { rows: [{ lead_id: leadId, registered_phone: "9876543210" }] };
    },
  };
  const started = startTelegramBookingLookup({}, now);
  const result = await enterName(started.state, database, "Booked Customer");

  assert.match(searchSql, /FROM deals d/);
  assert.match(searchSql, /d\.stage IN \('Booked', 'Closed Won'\)/);
  assert.match(searchSql, /d\.customer_name/);
  assert.match(searchSql, /ORDER BY lead_id/);
  assert.doesNotMatch(searchSql, /ORDER BY l\.id/);
  assert.match(searchSql, /COALESCE\(c\.full_name, ''\)/);
  assert.match(searchSql, /REGEXP_REPLACE\(BTRIM\(COALESCE\(c\.full_name, ''\)\), '\[\[:space:\]\]\+'/);
  assert.doesNotMatch(searchSql, /v\.source IN \('AI Agent', 'Telegram'\)/);
  assert.match(searchSql, /r\.status IN \('Pending', 'Reserved', 'Payment Pending', 'Confirmed', 'Cancelled'\)/);
  assert.doesNotMatch(searchSql, /l\.source = 'AI Agent'/);
  assert.equal(result.state.pendingAction, "booking_lookup_verify");
  assert.doesNotMatch(result.reply, /Booked Customer|9876543210|[0-9a-f]{8}-[0-9a-f-]{27}/i);
});

test("booking lookup asks for a full name and does not accept a mobile number in the name step", async () => {
  let searchSql = "";
  let searchValues;
  const started = startTelegramBookingLookup({}, now);
  const result = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "+91 90804-64718",
    state: started.state,
    now,
    database: {
      async query(statement, values) {
        searchSql = statement;
        searchValues = values;
        return { rows: [] };
      },
    },
  });

  assert.equal(result.state.pendingAction, "booking_lookup_name");
  assert.equal(searchValues, undefined);
  assert.equal(searchSql, "");
  assert.match(result.reply, /registered full name/i);
});

test("booking name query errors propagate to the webhook error logger", async () => {
  const started = startTelegramBookingLookup({}, now);
  const databaseError = Object.assign(
    new Error("for SELECT DISTINCT, ORDER BY expressions must appear in select list"),
    { code: "42P10" },
  );
  await assert.rejects(
    enterName(started.state, {
      async query() {
        throw databaseError;
      },
    }),
    (error) => error === databaseError,
  );
});

test("full numbers are not accepted; last four digits verify the selected CRM record", async () => {
  const secondLeadId = "another-internal-id";
  const secondCustomerId = "23c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const selectedCustomer = {
    lead_id: secondLeadId,
    customer_id: secondCustomerId,
    customer_name: "Rajesh Kumar",
    customer_phone: "91 98765 00000",
  };
  const database = databaseWith({
    candidates: [
      { lead_id: leadId, customer_id: "13c4c6a9-9b15-4f2e-bec0-3bd85af7727e", customer_name: "Rajesh Kumar", customer_phone: "+919876547890" },
      { lead_id: secondLeadId, customer_id: secondCustomerId, customer_name: "Rajesh Kumar", customer_phone: "91 98765 00000" },
    ],
    selectedCustomers: [
      { ...customer, lead_id: leadId, customer_id: "13c4c6a9-9b15-4f2e-bec0-3bd85af7727e", customer_phone: "+919876547890" },
      selectedCustomer,
    ],
    bookings: [{
      customer_name: "Rajesh Kumar",
      booking_reference: "SCX-SECOND-BOOKING",
      booking_date: "2026-06-11T09:00:00.000Z",
      booking_status: "Confirmed",
      property_name: "Anna Nagar Homes",
      property_id: "PROP-002",
      property_type: "Apartment",
      property_address: "Anna Nagar, Chennai",
      property_location: "Anna Nagar",
      property_city: "Chennai",
      bedrooms: 2,
      bathrooms: 2,
      price: "7500000",
      site_visit_starts_at: null,
      site_visit_timezone: null,
    }],
  });
  const started = startTelegramBookingLookup({}, now);
  const matches = await enterName(started.state, database);
  const fullNumber = await enterLastFour(matches.state, database, "9876500000");
  assert.equal(fullNumber.state.pendingAction, "booking_lookup_verify");
  assert.match(fullNumber.reply, /exactly 4 numeric digits/i);

  const suffix = await enterLastFour(fullNumber.state, database, "0000");
  assert.equal(suffix.state.pendingAction, "booking_lookup_done");
  assert.match(suffix.reply, /Property: Anna Nagar Homes/);
  assert.match(suffix.reply, /Property ID: PROP-002/);
  assert.doesNotMatch(suffix.reply, /Porur Heights|another-internal-id|9876500000/);
  assert.equal(suffix.state.verifiedLeadId, secondLeadId);
});

test("missing CRM phone is handled without attempting verification", async () => {
  const started = startTelegramBookingLookup({}, now);
  const result = await enterName(started.state, databaseWith({
    candidates: [{ lead_id: leadId, customer_name: "Rajesh Kumar", registered_phone: null }],
  }));
  assert.equal(result.state.pendingAction, "booking_lookup_name");
  assert.match(result.reply, /registered mobile number is not available/);
  assert.doesNotMatch(result.reply, /98765|76c4c6a9/);
});

test("valid suffix displays the booking for the exact CRM customer ID", async () => {
  const customerId = "53c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const started = startTelegramBookingLookup({}, now);
  const baseDatabase = databaseWith({
    candidates: [{
      lead_id: leadId,
      customer_id: customerId,
      customer_name: "Rajesh Kumar",
      customer_phone: customer.registered_phone,
    }],
    selectedCustomers: [{
      lead_id: leadId,
      customer_id: customerId,
      customer_name: "Rajesh Kumar",
      customer_phone: customer.registered_phone,
    }],
    bookings: [{
      customer_name: "Rajesh Kumar",
      booking_reference: "SV-76C4C6A99B15",
      booking_reference_aliases: ["SCX-76C4C6A99B154F2EBEC0"],
      booking_date: "2026-06-10T09:00:00.000Z",
      booking_status: "Confirmed",
      property_id: "PROP-001",
      property_name: "Porur Heights",
      property_type: "Apartment",
      property_address: "12 Example Road, Porur",
      property_location: "Porur",
      property_city: "Chennai",
      bedrooms: 3,
      bathrooms: 2,
      price: "8500000",
      site_visit_starts_at: "2026-06-20T05:30:00.000Z",
      site_visit_timezone: "Asia/Kolkata",
      assigned_employee_name: "Priya Menon",
      assigned_employee_email: "priya@example.com",
    }],
  });
  let bookingQuery = "";
  let bookingValues;
  const database = {
    async query(statement, values) {
      if (statement.includes("AS booking_reference") && statement.includes("FROM site_visits v")) {
        bookingQuery = statement;
        bookingValues = values;
      }
      return baseDatabase.query(statement, values);
    },
  };
  const nameResult = await enterName(started.state, database);
  assert.equal(nameResult.state.pendingAction, "booking_lookup_verify");
  assert.equal(nameResult.reply, TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT);

  let linkParameters;
  const verified = await enterLastFour(
    nameResult.state,
    database,
    "3210",
    now,
    async (parameters) => { linkParameters = parameters; },
  );
  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.deepEqual(verified.replyMarkup, { remove_keyboard: true });
  assert.equal(verified.state.customerName, "Rajesh Kumar");
  assert.equal(linkParameters.leadId, leadId);
  assert.equal(linkParameters.linkedVia, "telegram_booking_lookup_phone_last4");
  assert.equal(linkParameters.allowVerifiedCustomerSwitch, true);
  assert.match(verified.reply, /My Booking Details/);
  assert.match(verified.reply, /Customer Name: Rajesh Kumar/);
  assert.match(verified.reply, /Booking ID: SV-76C4C6A99B15/);
  assert.match(verified.reply, /Property: Porur Heights/);
  assert.match(verified.reply, /Property ID: PROP-001/);
  assert.match(verified.reply, /Property Type: Apartment/);
  assert.match(verified.reply, /Bedrooms: 3/);
  assert.match(verified.reply, /Bathrooms: 2/);
  assert.match(verified.reply, /Price: ₹85,00,000/);
  assert.match(verified.reply, /Location: 12 Example Road, Porur \| Porur, Chennai/);
  assert.match(verified.reply, /Booking Status: Confirmed/);
  assert.match(verified.reply, /Site Visit:/);
  assert.match(verified.reply, /Assigned Employee: Priya Menon/);
  assert.match(verified.reply, /Employee Contact: priya@example\.com/);
  assert.deepEqual(bookingValues, [customerId, leadId]);
  assert.match(bookingQuery, /l\.customer_id = \$1/);
  assert.match(bookingQuery, /'SV-' \|\| UPPER\(SUBSTRING\(REPLACE\(v\.id::text, '-', ''\), 1, 12\)\)/);
  assert.match(bookingQuery, /'SCX-' \|\| UPPER\(SUBSTRING\(REPLACE\(v\.id::text, '-', ''\), 1, 20\)\)/);
  assert.match(bookingQuery, /DISTINCT ON \(booking_reference\)/);
  assert.doesNotMatch(bookingQuery, /p\.id\s*=\s*\$1/);
  assert.doesNotMatch(verified.reply, /9876543210|76c4c6a9-9b15/);
});

test("the reported 1990 suffix verifies and returns its matching CRM booking without a contact prompt", async () => {
  const customerWithReportedSuffix = {
    ...customer,
    registered_phone: "+91 987 654-1990",
  };
  const database = databaseWith({
    candidates: [customerWithReportedSuffix],
    selectedCustomers: [customerWithReportedSuffix],
    bookings: [{
      booking_reference: "SCX-1990-BOOKING",
      booking_status: "Confirmed",
      property_id: "PROP-1990",
      property_name: "Synthetic Match Property",
    }],
  });
  const nameResult = await enterName(startTelegramBookingLookup({}, now).state, database);
  const verified = await enterLastFour(nameResult.state, database, "1990");

  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.match(verified.reply, /Booking ID: SCX-1990-BOOKING/);
  assert.doesNotMatch(verified.reply, /Share my number|registered number using/i);
});

test("invalid suffix input reveals no booking data", async () => {
  for (const invalid of ["123", "12345", "abcd"]) {
    const database = databaseWith({
      candidates: [{ ...customer }],
      bookings: [{
        booking_reference: "PRIVATE-BOOKING",
        property_id: "PRIVATE-PROPERTY",
        property_name: "Private Property",
      }],
    });
    const started = startTelegramBookingLookup({}, now);
    const nameResult = await enterName(started.state, database);
    const rejected = await enterLastFour(nameResult.state, database, invalid);
    assert.equal(rejected.state.pendingAction, "booking_lookup_verify");
    assert.match(rejected.reply, /exactly 4 numeric digits/i);
    assert.doesNotMatch(rejected.reply, /PRIVATE-BOOKING|PRIVATE-PROPERTY|Private Property/);
  }
});

test("/cancel clears an active booking verification session", async () => {
  const started = startTelegramBookingLookup({}, now);
  const nameResult = await enterName(started.state, databaseWith({
    candidates: [{ ...customer }],
  }));
  const cancelled = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "/cancel",
    state: nameResult.state,
    database: databaseWith({
      bookings: [{
        booking_reference: "PRIVATE-BOOKING",
        property_name: "Private Property",
      }],
    }),
    now,
  });

  assert.equal(cancelled.state.pendingAction, null);
  assert.equal(cancelled.state.bookingLookup, null);
  assert.equal(cancelled.state.verifiedLeadId, null);
  assert.match(cancelled.reply, /booking lookup cancelled/i);
  assert.doesNotMatch(cancelled.reply, /PRIVATE-BOOKING|Private Property/);
});

test("customers sharing a property see only bookings selected by their CRM customer ID", async () => {
  const secondLeadId = "23c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const firstCustomerId = "53c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const secondCustomerId = "63c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  let bookingValues;
  let bookingQuery = "";
  const database = withTelegramVerificationLimits({
    async query(statement, values = []) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return {
          rows: [
            { lead_id: leadId, customer_id: firstCustomerId, customer_phone: "+919876543210" },
            { lead_id: secondLeadId, customer_id: secondCustomerId, customer_phone: "+919876500000" },
          ],
        };
      }
      if (statement.includes("FROM leads l")) {
        return {
          rows: [
            { lead_id: leadId, customer_id: firstCustomerId, customer_phone: "+919876543210" },
            { lead_id: secondLeadId, customer_id: secondCustomerId, customer_phone: "+919876500000" },
          ],
        };
      }
      if (statement.includes("AS booking_reference") && statement.includes("FROM site_visits v")) {
        bookingQuery = statement;
        bookingValues = values;
        return {
          rows: [{
            booking_reference: "SCX-CUSTOMER-ONE",
            booking_status: "Confirmed",
            property_id: "SHARED-PROPERTY",
            property_name: "Shared Property",
            property_type: "Apartment",
            property_address: "Chennai",
            booking_date: "2026-06-10T09:00:00.000Z",
          }],
        };
      }
      throw new Error("Unexpected CRM booking lookup query.");
    },
  });
  const nameResult = await enterName(startTelegramBookingLookup({}, now).state, database);
  const verified = await enterLastFour(nameResult.state, database, "3210");

  assert.deepEqual(bookingValues, [firstCustomerId, leadId]);
  assert.match(bookingQuery, /l\.customer_id = \$1/);
  assert.doesNotMatch(bookingQuery, /property_id\s*=\s*\$1/);
  assert.match(verified.reply, /SCX-CUSTOMER-ONE/);
  assert.match(verified.reply, /Property ID: SHARED-PROPERTY/);
  assert.doesNotMatch(verified.reply, /CUSTOMER-TWO|9876500000/);
});

test("Haven-sourced customer phone fields take precedence over a stale Lead phone", async () => {
  const customerId = "73c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  let searchSql = "";
  const database = withTelegramVerificationLimits({
    async query(statement, values = []) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return {
          rows: [{
            lead_id: leadId,
            customer_id: customerId,
            customer_phone: "91 98765 43210",
            lead_phone: "+919876500000",
          }],
        };
      }
      if (statement.includes("FROM leads l")) {
        searchSql = statement;
        return {
          rows: [{
            lead_id: leadId,
            customer_id: customerId,
            customer_phone: "91 98765 43210",
            lead_phone: "+919876500000",
          }],
        };
      }
      if (statement.includes("AS booking_reference") && statement.includes("FROM site_visits v")) {
        return { rows: [] };
      }
      throw new Error("Unexpected CRM booking lookup query.");
    },
  });
  const nameResult = await enterName(startTelegramBookingLookup({}, now).state, database);
  const verified = await enterLastFour(nameResult.state, database, "3210");

  assert.match(searchSql, /LEFT JOIN customers c ON c\.id = l\.customer_id/);
  assert.doesNotMatch(searchSql, /l\.source\s*=/);
  assert.match(verified.reply, /no bookings were found under your account/i);
  assert.doesNotMatch(verified.reply, /8765|customer_id|[0-9a-f]{8}-[0-9a-f-]{27}/i);
});

test("verified lookup includes CRM-origin visits and uses the matched customer's CRM records", async () => {
  const customerId = "53c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  let detailsSql = "";
  const database = {
    async query(statement, values = []) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return {
          rows: [{
            lead_id: leadId,
            customer_id: customerId,
            customer_name: "Synthetic Telegram Customer",
            customer_phone: "+919080464718",
          }],
        };
      }
      if (statement.includes("FROM leads l")) {
        return {
          rows: [{
            lead_id: leadId,
            customer_id: customerId,
            customer_phone: "9080464718",
          }],
        };
      }
      if (statement.includes("AS booking_reference") && statement.includes("FROM site_visits v")) {
        detailsSql = statement;
        assert.deepEqual(values, [customerId, leadId]);
        return {
          rows: [{
            customer_name: "Synthetic Telegram Customer",
            booking_reference: "SCX-TELEGRAM-BOOKING",
            booking_date: "2026-12-20T09:00:00.000Z",
            booking_status: "Pending",
            property_id: "HAVEN-001",
            property_name: "Synthetic Porur Home",
            property_type: "Apartment",
            property_address: "1 Demo Road, Porur",
            property_location: "Porur",
            property_city: "Chennai",
            bedrooms: 2,
            bathrooms: 2,
            price: "5000000",
            site_visit_starts_at: "2026-12-22T05:30:00.000Z",
            site_visit_timezone: "Asia/Kolkata",
          }],
        };
      }
      throw new Error("Unexpected Telegram booking lookup query.");
    },
  };
  const limitedDatabase = withTelegramVerificationLimits(database);
  const started = startTelegramBookingLookup({}, now);
  const nameResult = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "Synthetic Telegram Customer",
    state: started.state,
    database: limitedDatabase,
    now,
  });
  let linkedLeadId = null;
  const verified = await enterLastFour(
    nameResult.state,
    limitedDatabase,
    "4718",
    now,
    async ({ leadId: id }) => { linkedLeadId = id; },
  );

  assert.equal(linkedLeadId, leadId);
  assert.match(detailsSql, /l\.customer_id = \$1/);
  assert.doesNotMatch(detailsSql, /property_id\s*=\s*\$1/);
  assert.doesNotMatch(detailsSql, /v\.source IN \('AI Agent', 'Telegram'\)/);
  assert.match(detailsSql, /r\.status IN \('Pending', 'Reserved', 'Payment Pending', 'Confirmed', 'Cancelled'\)/);
  assert.match(verified.reply, /Booking Status: Pending/);
  assert.match(verified.reply, /Booking ID: SCX-TELEGRAM-BOOKING/);
  assert.match(verified.reply, /Property: Synthetic Porur Home/);
  assert.match(verified.reply, /Property ID: HAVEN-001/);
  assert.match(verified.reply, /Location: 1 Demo Road, Porur \| Porur, Chennai/);
  assert.match(verified.reply, /Site Visit:/);
  assert.doesNotMatch(verified.reply, /9080464718|76c4c6a9-9b15/);
});

test("booking lookup deduplicates sibling leads for one verified CRM customer", async () => {
  const secondLeadId = "23c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const customerId = "53c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  let detailQuery = "";
  const database = withTelegramVerificationLimits({
    async query(statement, values = []) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return {
          rows: [
            { ...customer, customer_id: customerId, customer_phone: customer.registered_phone },
            { ...customer, lead_id: secondLeadId, customer_id: customerId, customer_phone: customer.registered_phone },
          ],
        };
      }
      if (statement.includes("FROM leads l")) {
        return {
          rows: [
            { ...customer, customer_id: customerId, customer_phone: customer.registered_phone },
            { ...customer, lead_id: secondLeadId, customer_id: customerId, customer_phone: customer.registered_phone },
          ],
        };
      }
      if (statement.includes("AS booking_reference") && statement.includes("FROM site_visits v")) {
        detailQuery = statement;
        assert.deepEqual(values, [customerId, leadId]);
        return {
          rows: [{
            customer_name: "Rajesh Kumar",
            booking_reference: "SCX-SIBLING-BOOKING",
            booking_status: "Confirmed",
            property_name: "Porur Heights",
          }],
        };
      }
      throw new Error("Unexpected CRM booking lookup query.");
    },
  });
  const started = startTelegramBookingLookup({}, now);
  const nameResult = await enterName(started.state, database);
  const verified = await enterLastFour(nameResult.state, database, "3210");

  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.match(verified.reply, /SCX-SIBLING-BOOKING/);
  assert.match(detailQuery, /l\.customer_id = \$1/);
});

test("last-four matching accepts normalized country-code and local CRM phone formats", async () => {
  for (const registeredPhone of [
    "+91 (987) 654-3210",
    "91 987 654 3210",
    "9876543210",
  ]) {
    const database = databaseWith({
      candidates: [{ ...customer, registered_phone: registeredPhone }],
      selectedCustomers: [{ ...customer, registered_phone: registeredPhone }],
      bookings: [{
        customer_name: "Rajesh Kumar",
        booking_reference: "SCX-BOOKING",
        booking_status: "Confirmed",
        property_name: "Porur Heights",
        property_id: "PROP-001",
      }],
    });
    const started = startTelegramBookingLookup({}, now);
    const nameResult = await enterName(started.state, database);
    const verified = await enterLastFour(nameResult.state, database, "3210");

    assert.equal(verified.state.pendingAction, "booking_lookup_done", registeredPhone);
    assert.match(verified.reply, /Property: Porur Heights/, registeredPhone);
  }
});

test("verified lead with no booking returns the requested message and its true lead status", async () => {
  const started = startTelegramBookingLookup({}, now);
  const database = databaseWith({
    candidates: [{ lead_id: leadId, customer_name: "Rajesh Kumar", lead_phone: customer.registered_phone }],
    selectedCustomers: [{
      lead_id: leadId,
      customer_name: "Rajesh Kumar",
      lead_phone: customer.registered_phone,
      lead_status: "Qualified",
    }],
    bookings: [],
  });
  const nameResult = await enterName(started.state, database);
  const verified = await enterLastFour(nameResult.state, database, "3210");
  assert.equal(verified.reply,
    "We verified your details, but no bookings were found under your account. You can contact our team for assistance.\nYour CRM record is a Lead (status: Qualified), not a confirmed Customer or booking.");
});

test("multiple bookings require a booking reference and reveal only the selected booking", async () => {
  const bookings = [
    {
      customer_name: "Rajesh Kumar",
      booking_reference: "SV-FIRST-BOOKING",
      booking_reference_aliases: ["SCX-FIRST-BOOKING"],
      booking_date: "2026-06-10T09:00:00.000Z",
      booking_status: "Confirmed",
      property_name: "Porur Heights",
      property_id: "PROP-001",
      property_type: "Apartment",
      property_address: "Porur, Chennai",
      property_location: "Porur",
      property_city: "Chennai",
    },
    {
      customer_name: "Rajesh Kumar",
      booking_reference: "SV-SECOND-BOOKING",
      booking_reference_aliases: ["SCX-SECOND-BOOKING"],
      booking_date: "2026-06-11T09:00:00.000Z",
      booking_status: "Booked",
      property_name: "Anna Nagar Homes",
      property_id: "PROP-002",
      property_type: "Villa",
      property_address: "Anna Nagar, Chennai",
      property_location: "Anna Nagar",
      property_city: "Chennai",
    },
  ];
  const database = databaseWith({
    candidates: [{ ...customer }],
    bookings,
  });
  const started = startTelegramBookingLookup({}, now);
  const nameResult = await enterName(started.state, database);
  const prompt = await enterLastFour(nameResult.state, database, "3210");
  assert.equal(prompt.state.pendingAction, "booking_lookup_reference");
  assert.equal(prompt.reply, TELEGRAM_BOOKING_LOOKUP_REFERENCE_PROMPT);
  assert.deepEqual(prompt.replyMarkup, { remove_keyboard: true });
  assert.doesNotMatch(prompt.reply, /Porur Heights|Anna Nagar Homes|PROP-00/);

  const verified = await enterBookingReference(prompt.state, database, "SV-SECOND-BOOKING");
  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.match(verified.reply, /Booking ID: SV-SECOND-BOOKING[\s\S]*Property: Anna Nagar Homes[\s\S]*Property ID: PROP-002/);
  assert.doesNotMatch(verified.reply, /SV-FIRST-BOOKING|Porur Heights|PROP-001/);
});

test("legacy SCX site-visit references remain accepted as aliases for the verified booking", async () => {
  const database = databaseWith({
    candidates: [{ ...customer }],
    bookings: [
      { booking_reference: "SV-FIRST", booking_reference_aliases: ["SCX-FIRST"], property_name: "First property" },
      { booking_reference: "SV-SECOND", booking_reference_aliases: ["SCX-SECOND"], property_name: "Second property" },
    ],
  });
  const nameResult = await enterName(startTelegramBookingLookup({}, now).state, database);
  const prompt = await enterLastFour(nameResult.state, database, "3210");
  const result = await enterBookingReference(prompt.state, database, "SCX-SECOND");

  assert.equal(result.state.pendingAction, "booking_lookup_done");
  assert.match(result.reply, /Booking ID: SV-SECOND[\s\S]*Property: Second property/);
  assert.doesNotMatch(result.reply, /First property|SCX-FIRST/);
});

test("malformed and unowned booking IDs reveal no details and a valid retry succeeds", async () => {
  const database = databaseWith({
    candidates: [{ ...customer }],
    bookings: [
      { booking_reference: "SV-FIRST", property_name: "First property" },
      { booking_reference: "SV-SECOND", property_name: "Second property" },
    ],
  });
  const nameResult = await enterName(startTelegramBookingLookup({}, now).state, database);
  const prompt = await enterLastFour(nameResult.state, database, "3210");
  const malformed = await enterBookingReference(prompt.state, database, "SV invalid");
  assert.match(malformed.reply, /booking reference/i);
  assert.doesNotMatch(malformed.reply, /First property|Second property/);

  const unowned = await enterBookingReference(malformed.state, database, "SV-OTHER-CUSTOMER");
  assert.match(unowned.reply, /did not match/i);
  assert.doesNotMatch(unowned.reply, /First property|Second property/);

  const verified = await enterBookingReference(unowned.state, database, "SV-SECOND");
  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.match(verified.reply, /Booking ID: SV-SECOND[\s\S]*Property: Second property/);
  assert.doesNotMatch(verified.reply, /First property/);
});

test("a database timeout during Booking ID validation does not consume verification attempts", async () => {
  const selectedCustomer = { ...customer, customer_id: null };
  let selectedCustomerQueries = 0;
  let verificationFailureWrites = 0;
  let shouldTimeout = true;
  const databaseWithTimeout = withTelegramVerificationLimits({
    async query(statement, values = []) {
      if (statement.includes("AS booking_reference") && statement.includes("FROM site_visits v")) {
        return {
          rows: [
            { booking_reference: "SV-FIRST", property_name: "First property" },
            { booking_reference: "SV-SECOND", property_name: "Second property" },
          ],
        };
      }
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        selectedCustomerQueries += 1;
        if (selectedCustomerQueries === 2 && shouldTimeout) {
          shouldTimeout = false;
          throw Object.assign(new Error("CRM database timeout"), { code: "ETIMEDOUT" });
        }
        return { rows: [selectedCustomer] };
      }
      if (statement.includes("FROM leads l")) return { rows: [selectedCustomer] };
      throw new Error("Unexpected CRM booking lookup query.");
    },
  });
  const database = {
    async query(statement, values) {
      if (statement.includes("INSERT INTO telegram_verification_limits")) verificationFailureWrites += 1;
      return databaseWithTimeout.query(statement, values);
    },
  };
  const nameResult = await enterName(startTelegramBookingLookup({}, now).state, database);
  const prompt = await enterLastFour(nameResult.state, database, "3210");

  const unavailable = await enterBookingReference(prompt.state, database, "SV-SECOND");
  assert.match(unavailable.reply, /temporarily unavailable/i);
  assert.equal(unavailable.state.pendingAction, "booking_lookup_reference");
  assert.equal(verificationFailureWrites, 0);

  const retried = await enterBookingReference(unavailable.state, database, "SV-SECOND");
  assert.equal(retried.state.pendingAction, "booking_lookup_done");
  assert.match(retried.reply, /Booking ID: SV-SECOND/);
  assert.equal(verificationFailureWrites, 0);
});

test("matching suffixes across customers require a reference before showing either booking", async () => {
  const secondLeadId = "23c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const firstCustomerId = "53c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const secondCustomerId = "63c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
  const candidates = [
    { lead_id: leadId, customer_id: firstCustomerId, customer_name: "Rajesh Kumar", customer_phone: "+919876543210" },
    { lead_id: secondLeadId, customer_id: secondCustomerId, customer_name: "Rajesh Kumar", customer_phone: "+919876543210" },
  ];
  const records = {
    [firstCustomerId]: [{
      booking_reference: "SCX-FIRST-CUSTOMER",
      booking_status: "Confirmed",
      property_name: "First Customer Property",
      property_id: "PROP-001",
    }],
    [secondCustomerId]: [{
      booking_reference: "SCX-SECOND-CUSTOMER",
      booking_status: "Pending",
      property_name: "Second Customer Property",
      property_id: "PROP-002",
    }],
  };
  const database = withTelegramVerificationLimits({
    async query(statement, values = []) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return { rows: candidates.filter((row) => values[0].includes(row.lead_id)) };
      }
      if (statement.includes("AS booking_reference") && statement.includes("FROM site_visits v")) {
        return { rows: records[values[0]] || [] };
      }
      if (statement.includes("FROM leads l")) return { rows: candidates };
      throw new Error("Unexpected CRM booking lookup query.");
    },
  });
  const nameResult = await enterName(startTelegramBookingLookup({}, now).state, database);
  const prompt = await enterLastFour(nameResult.state, database, "3210");

  assert.equal(prompt.state.pendingAction, "booking_lookup_reference");
  assert.doesNotMatch(prompt.reply, /First Customer Property|Second Customer Property|PROP-00/);

  const verified = await enterBookingReference(prompt.state, database, "SCX-SECOND-CUSTOMER");
  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.match(verified.reply, /Property: Second Customer Property/);
  assert.doesNotMatch(verified.reply, /First Customer Property|SCX-FIRST-CUSTOMER|PROP-001/);
});

test("wrong digits are counted and the third failure applies a cooldown", async () => {
  const started = startTelegramBookingLookup({}, now);
  const database = databaseWith({
    candidates: [{ lead_id: leadId, customer_name: "Rajesh Kumar", registered_phone: customer.registered_phone }],
  });
  const nameResult = await enterName(started.state, database);
  const first = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "9000000000",
    state: nameResult.state,
    database,
    now,
  });
  assert.match(first.reply, /2 attempts left/);
  const second = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "9000000001",
    state: first.state,
    database,
    now,
  });
  assert.match(second.reply, /1 attempt left/);
  const third = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "9000000002",
    state: second.state,
    database,
    now,
  });
  assert.match(third.reply, /try again in 10 minutes/);
  assert.ok(Date.parse(third.state.bookingLookup.lockedUntil) > now.getTime());
});

test("restarting the lookup cannot reset the persisted verification cooldown", async () => {
  const database = databaseWith({
    candidates: [{ lead_id: leadId, customer_name: "Rajesh Kumar", registered_phone: customer.registered_phone }],
    bookings: [{
      customer_name: "Rajesh Kumar",
      booking_reference: "SCX-PRIVATE",
      booking_status: "Confirmed",
      property_name: "Private Property",
    }],
  });
  let started = startTelegramBookingLookup({}, now);
  let nameResult = await enterName(started.state, database);
  let state = nameResult.state;
  for (const wrongPhone of ["0000", "0001", "0002"]) {
    const failed = await advanceTelegramBookingLookup({
      chatId: "private-chat",
      conversationId: "telegram-conversation",
      message: wrongPhone,
      state,
      database,
      now,
    });
    state = failed.state;
  }

  started = startTelegramBookingLookup({}, now);
  const blocked = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "Rajesh Kumar",
    state: started.state,
    database,
    now,
  });

  assert.match(blocked.reply, /Too many incorrect attempts/);
  assert.match(blocked.reply, /try again after/);
  assert.doesNotMatch(blocked.reply, /Private Property|SCX-PRIVATE|Rajesh Kumar/);
});

test("verification sessions expire after inactivity", async () => {
  const started = startTelegramBookingLookup({}, now);
  const nameResult = await enterName(started.state, databaseWith({
    candidates: [{ lead_id: leadId, customer_name: "Rajesh Kumar", registered_phone: customer.registered_phone }],
  }));
  const expired = await advanceTelegramBookingLookup({
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message: "+91 9876543210",
    state: nameResult.state,
    database: databaseWith(),
    now: new Date(now.getTime() + 10 * 60 * 1000),
  });
  assert.equal(expired.reply, "This booking lookup expired. Please enter the customer name again.");
  assert.equal(expired.state.pendingAction, "booking_lookup_name");
});

test("name-entry sessions also expire after inactivity", async () => {
  const started = startTelegramBookingLookup({}, now);
  const expired = await enterName(
    started.state,
    databaseWith({ candidates: [{ lead_id: leadId, customer_name: "Rajesh Kumar", registered_phone: customer.registered_phone }] }),
    "Rajesh Kumar",
    new Date(now.getTime() + 10 * 60 * 1000),
  );
  assert.equal(expired.reply, "This booking lookup expired. Please enter the customer name again.");
  assert.equal(expired.state.pendingAction, "booking_lookup_name");
});
