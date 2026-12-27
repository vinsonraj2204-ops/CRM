import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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
const bookingLookupSchemaMigration = await readFile(
  new URL("../migrations/044_telegram_booking_lookup_schema.sql", import.meta.url),
  "utf8",
);
const leadId = "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const secondLeadId = "23c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const customer = {
  lead_id: leadId,
  customer_id: "53c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
  customer_name: "Rajesh Kumar",
  registered_phone: "+91 (987) 654-3210",
};
const booking = {
  lead_id: leadId,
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
  assigned_employee_name: "Lead Assignee",
  assigned_employee_email: "assignee@example.test",
};

function databaseWith({
  candidates = [],
  selectedCustomers = candidates,
  bookings = [],
  allBookings = false,
} = {}) {
  return withTelegramVerificationLimits({
    async query(statement, values = []) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        const selected = new Set(values[0] || []);
        return { rows: selectedCustomers.filter((row) => selected.has(row.lead_id)) };
      }
      if (statement.includes("WITH booking_records AS")) {
        assert.match(statement, /COALESCE\(visit_assigned\.display_name, lead_assigned\.display_name\)/);
        assert.match(statement, /COALESCE\(visit_assigned\.email, lead_assigned\.email\)/);
        return {
          rows: allBookings
            ? bookings
            : bookings.filter((row) => !row.lead_id || row.lead_id === values[1]),
        };
      }
      if (statement.includes("SELECT DISTINCT l.id::text AS lead_id")) {
        return { rows: candidates };
      }
      throw new Error("Unexpected CRM booking lookup query.");
    },
  });
}

function lookupArgs(state, message, database, extra = {}) {
  return {
    chatId: "private-chat",
    conversationId: "telegram-conversation",
    message,
    state,
    database,
    now,
    ...extra,
  };
}

async function enterName(state, database, name = "Rajesh Kumar") {
  return advanceTelegramBookingLookup(lookupArgs(state, name, database));
}

async function selectLead(state, database, selection = "1") {
  return advanceTelegramBookingLookup(lookupArgs(state, selection, database));
}

async function enterPhone(state, database, phone = "+919876543210", extra = {}) {
  return advanceTelegramBookingLookup(lookupArgs(state, phone, database, extra));
}

async function enterBookingId(state, database, bookingId, extra = {}) {
  return advanceTelegramBookingLookup(lookupArgs(state, bookingId, database, {
    linkIdentity: async () => {},
    ...extra,
  }));
}

test("booking lookup requests the CRM customer name and handles unmatched names", async () => {
  const started = startTelegramBookingLookup({}, now);
  assert.equal(started.reply, TELEGRAM_BOOKING_LOOKUP_WELCOME);
  assert.equal(started.state.pendingAction, "booking_lookup_name");

  const notFound = await enterName(started.state, databaseWith(), "Nobody");
  assert.equal(notFound.reply, TELEGRAM_BOOKING_LOOKUP_NOT_FOUND);
  assert.equal(notFound.state.pendingAction, "booking_lookup_name");
});

test("name search uses CRM records only and does not substitute Telegram identity", async () => {
  let searchSql = "";
  let searchValues;
  const database = databaseWith({ candidates: [customer] });
  const originalQuery = database.query;
  database.query = async (statement, values = []) => {
    if (statement.includes("SELECT DISTINCT l.id::text AS lead_id")) {
      searchSql = statement;
      searchValues = values;
    }
    return originalQuery(statement, values);
  };

  const result = await enterName(startTelegramBookingLookup({}, now).state, database);

  assert.equal(result.state.pendingAction, "booking_lookup_phone");
  assert.equal(result.reply, TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT);
  assert.deepEqual(searchValues, ["Rajesh Kumar"]);
  assert.match(searchSql, /FROM leads l\s+LEFT JOIN customers c/);
  assert.doesNotMatch(searchSql, /telegram|username|external_id/i);
});

test("similar CRM names require record selection before full-phone verification", async () => {
  const secondCustomer = {
    lead_id: secondLeadId,
    customer_id: null,
    customer_name: "Rajesh Kumar",
    record_type: "Lead record",
    registered_phone: "91 98765 00000",
  };
  const database = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }, secondCustomer],
    selectedCustomers: [
      { ...customer, record_type: "Customer record" },
      secondCustomer,
    ],
    bookings: [
      { ...booking, booking_reference: "SV-FIRST", property_name: "Private First Property" },
      { ...booking, lead_id: secondLeadId, booking_reference: "SV-SECOND", property_name: "Selected Property" },
    ],
  });

  test("leads belonging to one CRM customer are one lookup candidate and all their bookings are shown", async () => {
    const siblingLeadId = "33c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
    const firstLead = { ...customer, record_type: "Customer record" };
    const siblingLead = {
      ...customer,
      lead_id: siblingLeadId,
      record_type: "Customer record",
    };
    const siblingBooking = {
      ...booking,
      lead_id: siblingLeadId,
      booking_reference: "SV-SIBLING",
      property_name: "Anna Nagar Homes",
    };
    const database = databaseWith({
      candidates: [firstLead, siblingLead],
      selectedCustomers: [firstLead, siblingLead],
      bookings: [booking, siblingBooking],
      allBookings: true,
    });

    const named = await enterName(startTelegramBookingLookup({}, now).state, database);
    assert.equal(named.state.pendingAction, "booking_lookup_phone");
    assert.deepEqual(named.state.bookingLookup.candidateLeadIds, [leadId]);
    assert.equal(named.state.bookingLookup.selectedCustomerId, customer.customer_id);

    const phone = await enterPhone(named.state, database);
    const verified = await enterBookingId(phone.state, database, booking.booking_reference);
    assert.equal(verified.state.pendingAction, "booking_lookup_done");
    assert.match(verified.reply, /Property: Porur Heights/);
    assert.match(verified.reply, /Property: Anna Nagar Homes/);
  });
  const matches = await enterName(startTelegramBookingLookup({}, now).state, database);
  assert.equal(matches.state.pendingAction, "booking_lookup_select");
  assert.match(matches.reply, /1\. Rajesh Kumar/);
  assert.match(matches.reply, /2\. Rajesh Kumar/);
  assert.doesNotMatch(matches.reply, /98765|76c4c6a9|another-internal-id|Private First Property/);

  const selected = await selectLead(matches.state, database, "2");
  assert.equal(selected.state.pendingAction, "booking_lookup_phone");
  assert.equal(selected.reply, TELEGRAM_BOOKING_LOOKUP_VERIFY_PROMPT);
  const rejected = await enterPhone(selected.state, database, "+919876543210");
  assert.match(rejected.reply, /did not match/i);
  assert.match(rejected.reply, /2 attempts left/);
  assert.doesNotMatch(rejected.reply, /Selected Property|SV-SECOND/);

  const verifiedPhone = await enterPhone(rejected.state, database, "+919876500000");
  assert.equal(verifiedPhone.state.pendingAction, "booking_lookup_reference");
  const wrongBooking = await enterBookingId(verifiedPhone.state, database, "SV-FIRST");
  assert.match(wrongBooking.reply, /Booking ID did not match/i);
  assert.doesNotMatch(wrongBooking.reply, /Private First Property|Selected Property/);

  const verified = await enterBookingId(wrongBooking.state, database, "SV-SECOND");
  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.match(verified.reply, /Customer Name: Rajesh Kumar/);
  assert.match(verified.reply, /Booking ID: SV-SECOND/);
  assert.match(verified.reply, /Property: Selected Property/);
  assert.doesNotMatch(verified.reply, /Private First Property|9876500000|[0-9a-f]{8}-[0-9a-f-]{27}/i);
});

test("a single CRM match still requires both the full registered phone and Booking ID", async () => {
  const database = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [booking],
  });
  const named = await enterName(startTelegramBookingLookup({}, now).state, database);
  const phone = await enterPhone(named.state, database, "+91 987 654-3210");

  assert.equal(phone.state.pendingAction, "booking_lookup_reference");
  assert.equal(phone.reply, TELEGRAM_BOOKING_LOOKUP_REFERENCE_PROMPT);
  assert.doesNotMatch(phone.reply, /Porur Heights|Confirmed|SV-76C4C6A99B15/);
  assert.equal(phone.state.bookingLookup.phoneVerified, true);

  let linkedIdentity;
  const verified = await enterBookingId(phone.state, database, "SV-76C4C6A99B15", {
    linkIdentity: async (parameters) => { linkedIdentity = parameters; },
  });
  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.equal(linkedIdentity.leadId, leadId);
  assert.equal(linkedIdentity.linkedVia, "telegram_booking_lookup_phone_and_reference");
  assert.match(verified.reply, /Verification: Successful/);
  assert.match(verified.reply, /Customer Name: Rajesh Kumar/);
  assert.match(verified.reply, /Booking ID: SV-76C4C6A99B15/);
  assert.match(verified.reply, /Property: Porur Heights/);
  assert.match(verified.reply, /Property Address: 12 Example Road, Porur/);
  assert.match(verified.reply, /Google Maps: https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=12%20Example%20Road%2C%20Porur%2C%20Chennai/);
  assert.match(verified.reply, /Booking Status: Confirmed/);
  assert.match(verified.reply, /Site Visit:/);
  assert.match(verified.reply, /Assigned Employee: Lead Assignee/);
  assert.match(verified.reply, /Employee Contact: assignee@example\.test/);
  assert.doesNotMatch(verified.reply, /Property ID:|9876543210|76c4c6a9-9b15/i);
});

test("last four digits alone are not accepted as customer verification", async () => {
  const database = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [booking],
  });
  const named = await enterName(startTelegramBookingLookup({}, now).state, database);
  const rejected = await enterPhone(named.state, database, "3210");

  assert.equal(rejected.state.pendingAction, "booking_lookup_phone");
  assert.match(rejected.reply, /valid registered mobile number/i);
  assert.doesNotMatch(rejected.reply, /Porur Heights|SV-76C4C6A99B15/);
});

test("full phone formats normalize consistently without revealing the registered number", async () => {
  for (const [registeredPhone, submittedPhone] of [
    ["+91 (987) 654-3210", "9876543210"],
    ["91 987 654 3210", "+91-987-654-3210"],
    ["09876543210", "0091 987 654 3210"],
  ]) {
    const row = { ...customer, registered_phone: registeredPhone };
    const database = databaseWith({
      candidates: [{ ...row, record_type: "Customer record" }],
      selectedCustomers: [row],
      bookings: [booking],
    });
    const named = await enterName(startTelegramBookingLookup({}, now).state, database);
    const result = await enterPhone(named.state, database, submittedPhone);

    assert.equal(result.state.pendingAction, "booking_lookup_reference", registeredPhone);
    assert.equal(result.state.bookingLookup.phoneVerified, true);
    assert.doesNotMatch(result.reply, /9876543210/);
  }
});

test("missing CRM phone and unbooked records are handled without disclosing details", async () => {
  const missingPhone = await enterName(startTelegramBookingLookup({}, now).state, databaseWith({
    candidates: [{ lead_id: leadId, customer_name: "Rajesh Kumar", registered_phone: null }],
  }));
  assert.equal(missingPhone.state.pendingAction, "booking_lookup_name");
  assert.match(missingPhone.reply, /registered mobile number is not available/i);

  const noBookingDb = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [],
  });
  const named = await enterName(startTelegramBookingLookup({}, now).state, noBookingDb);
  const verifiedPhone = await enterPhone(named.state, noBookingDb);
  assert.equal(verifiedPhone.state.pendingAction, "booking_lookup_done");
  assert.match(verifiedPhone.reply, /verified, but no bookings were found/i);
  assert.doesNotMatch(verifiedPhone.reply, /Porur Heights|9876543210|PROP-001/);
});

test("Booking ID aliases are matched only against the selected lead's CRM bookings", async () => {
  let bookingValues;
  let bookingQuery = "";
  const database = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [{
      ...booking,
      booking_reference_aliases: ["SCX-LEGACY-BOOKING"],
    }],
  });
  const originalQuery = database.query;
  database.query = async (statement, values = []) => {
    if (statement.includes("WITH booking_records AS")) {
      bookingQuery = statement;
      bookingValues = values;
    }
    return originalQuery(statement, values);
  };
  const named = await enterName(startTelegramBookingLookup({}, now).state, database);
  const verifiedPhone = await enterPhone(named.state, database);
  const verified = await enterBookingId(verifiedPhone.state, database, "SCX-LEGACY-BOOKING");

  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.deepEqual(bookingValues, [null, leadId]);
  assert.match(bookingQuery, /JOIN leads l ON l\.id = v\.lead_id/);
  assert.match(bookingQuery, /LEFT JOIN properties p ON p\.id = v\.property_id/);
  assert.doesNotMatch(verified.reply, /Property ID:|PROP-001/);
});

test("site visit, legacy, reservation and deal Booking IDs all resolve for the selected lead", async () => {
  const bookings = [
    { booking_reference: "SV-BOOKING-001", booking_reference_aliases: ["SCX-BOOKING-001"], property_name: "Visit property" },
    { booking_reference: "PR-BOOKING-002", booking_reference_aliases: [], property_name: "Reservation property" },
    { booking_reference: "DEAL-BOOKING-003", booking_reference_aliases: [], property_name: "Deal property" },
  ];
  const cases = [
    { input: "SV-BOOKING-001", expectedReference: "SV-BOOKING-001", expectedProperty: "Visit property" },
    { input: "SCX-BOOKING-001", expectedReference: "SV-BOOKING-001", expectedProperty: "Visit property" },
    { input: "PR-BOOKING-002", expectedReference: "PR-BOOKING-002", expectedProperty: "Reservation property" },
    { input: "DEAL-BOOKING-003", expectedReference: "DEAL-BOOKING-003", expectedProperty: "Deal property" },
  ];

  for (const testCase of cases) {
    const database = databaseWith({
      candidates: [{ ...customer, record_type: "Customer record" }],
      selectedCustomers: [customer],
      bookings: bookings.map((item, index) => ({
        ...booking,
        ...item,
        booking_date: `2026-06-${String(10 + index).padStart(2, "0")}T09:00:00.000Z`,
      })),
    });
    const named = await enterName(startTelegramBookingLookup({}, now).state, database);
    const phone = await enterPhone(named.state, database);
    const result = await enterBookingId(phone.state, database, testCase.input);

    assert.equal(result.state.pendingAction, "booking_lookup_done", testCase.input);
    assert.match(result.reply, /Verification: Successful/, testCase.input);
    assert.match(result.reply, new RegExp(`Booking ID: ${testCase.expectedReference}`), testCase.input);
    assert.match(result.reply, new RegExp(`Property: ${testCase.expectedProperty}`), testCase.input);
  }
});

test("booking lookup diagnostics use safe identifiers and report verification outcomes", async () => {
  const database = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [booking],
  });
  const logs = [];
  const originalInfo = console.info;
  console.info = (...args) => logs.push(args);
  try {
    const named = await enterName(startTelegramBookingLookup({}, now).state, database);
    const phone = await enterPhone(named.state, database);
    const result = await enterBookingId(phone.state, database, booking.booking_reference);
    assert.equal(result.state.pendingAction, "booking_lookup_done");
  } finally {
    console.info = originalInfo;
  }

  const serializedLogs = JSON.stringify(logs);
  assert.match(serializedLogs, /Booking ID lookup attempted/);
  assert.match(serializedLogs, /CRM booking database lookup completed/);
  assert.match(serializedLogs, /Booking ID verification succeeded/);
  assert.match(serializedLogs, /Verified Telegram identity relink completed/);
  assert.match(serializedLogs, /telegramUserRef/);
  assert.doesNotMatch(serializedLogs, /private-chat|SV-76C4C6A99B15|9876543210|customer@example\.test|76c4c6a9-9b15/i);
});

test("booking lookup migration repairs deal columns required by every booking ID query", () => {
  for (const column of ["site_visit_id", "reservation_id", "archived_at", "customer_name", "property_name"]) {
    assert.match(
      bookingLookupSchemaMigration,
      new RegExp(`ADD COLUMN IF NOT EXISTS ${column}\\b`),
    );
  }
  assert.match(bookingLookupSchemaMigration, /ALTER COLUMN lead_id DROP NOT NULL/);
  assert.match(bookingLookupSchemaMigration, /ALTER COLUMN property_id DROP NOT NULL/);
});

test("Booking ID query failures log the safe database error and remain retryable", async () => {
  const baseDatabase = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [booking],
  });
  let bookingQueries = 0;
  const database = {
    async query(statement, values = []) {
      if (statement.includes("WITH booking_records AS") && ++bookingQueries === 2) {
        throw Object.assign(
          new Error("column d.reservation_id does not exist for +919876543210, customer@example.test"),
          { code: "42703" },
        );
      }
      return baseDatabase.query(statement, values);
    },
  };
  const logs = [];
  const originalError = console.error;
  console.error = (...args) => logs.push(args);
  try {
    const named = await enterName(startTelegramBookingLookup({}, now).state, database);
    const phone = await enterPhone(named.state, database);
    await assert.rejects(enterBookingId(phone.state, database, "SV-76C4C6A99B15"), {
      code: "42703",
    });
  } finally {
    console.error = originalError;
  }

  assert.equal(logs.length, 1);
  assert.equal(logs[0][0], "[TELEGRAM] Booking details database query failed.");
  assert.equal(logs[0][1].phase, "booking_id_verification");
  assert.equal(logs[0][1].errorCode, "42703");
  assert.match(logs[0][1].errorMessage, /d\.reservation_id does not exist/);
  assert.doesNotMatch(JSON.stringify(logs), /919876543210|customer@example\.test/);
});

test("wrong phone and Booking ID attempts are limited and then locked", async () => {
  const database = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [booking],
  });
  const named = await enterName(startTelegramBookingLookup({}, now).state, database);
  let state = named.state;
  for (const [index, wrongPhone] of ["+919000000000", "+919000000001", "+919000000002"].entries()) {
    const result = await enterPhone(state, database, wrongPhone);
    state = result.state;
    if (index < 2) {
      assert.match(result.reply, new RegExp(`${2 - index} ${index === 1 ? "attempt" : "attempts"} left`));
    }
    else assert.match(result.reply, /try again in 10 minutes/i);
  }
  assert.ok(Date.parse(state.bookingLookup.lockedUntil) > now.getTime());

  const restart = startTelegramBookingLookup(state, now);
  assert.match(restart.reply, /Too many incorrect attempts/i);
  assert.equal(restart.state.pendingAction, "booking_lookup_name");
});

test("invalid and unowned Booking IDs disclose no booking details and allow a correct retry", async () => {
  const database = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [
      { ...booking, booking_reference: "SV-FIRST", property_name: "First property" },
      { ...booking, booking_reference: "SV-SECOND", property_name: "Second property" },
    ],
  });
  const named = await enterName(startTelegramBookingLookup({}, now).state, database);
  const verifiedPhone = await enterPhone(named.state, database);
  const malformed = await enterBookingId(verifiedPhone.state, database, "SV invalid");
  assert.match(malformed.reply, /Booking ID/i);
  assert.doesNotMatch(malformed.reply, /First property|Second property/);

  const unowned = await enterBookingId(malformed.state, database, "SV-OTHER-CUSTOMER");
  assert.match(unowned.reply, /did not match/i);
  assert.doesNotMatch(unowned.reply, /First property|Second property/);

  const verified = await enterBookingId(unowned.state, database, "SV-SECOND");
  assert.equal(verified.state.pendingAction, "booking_lookup_done");
  assert.match(verified.reply, /Booking ID: SV-FIRST[\s\S]*Property: First property/);
  assert.match(verified.reply, /Booking ID: SV-SECOND[\s\S]*Property: Second property/);
});

test("a database timeout during Booking ID validation does not consume verification attempts", async () => {
  let shouldTimeout = true;
  let verificationFailureWrites = 0;
  const baseDatabase = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
    selectedCustomers: [customer],
    bookings: [booking],
  });
  let bookingQueries = 0;
  const database = {
    async query(statement, values = []) {
      if (statement.includes("INSERT INTO telegram_verification_limits")) verificationFailureWrites += 1;
      if (statement.includes("WITH booking_records AS") && ++bookingQueries > 1 && shouldTimeout) {
        shouldTimeout = false;
        throw Object.assign(new Error("CRM database timeout"), { code: "ETIMEDOUT" });
      }
      return baseDatabase.query(statement, values);
    },
  };
  const named = await enterName(startTelegramBookingLookup({}, now).state, database);
  const phone = await enterPhone(named.state, database);

  const unavailable = await enterBookingId(phone.state, database, "SV-76C4C6A99B15");
  assert.match(unavailable.reply, /temporarily unavailable/i);
  assert.equal(unavailable.state.pendingAction, "booking_lookup_reference");
  assert.equal(verificationFailureWrites, 0);

  const retried = await enterBookingId(unavailable.state, database, "SV-76C4C6A99B15");
  assert.equal(retried.state.pendingAction, "booking_lookup_done");
  assert.match(retried.reply, /Booking ID: SV-76C4C6A99B15/);
  assert.equal(verificationFailureWrites, 0);
});

test("cancel and expiry clear pending verification state", async () => {
  const database = databaseWith({
    candidates: [{ ...customer, record_type: "Customer record" }],
  });
  const named = await enterName(startTelegramBookingLookup({}, now).state, database);
  const cancelled = await advanceTelegramBookingLookup(lookupArgs(named.state, "/cancel", database));
  assert.equal(cancelled.state.pendingAction, null);
  assert.equal(cancelled.state.bookingLookup, null);
  assert.match(cancelled.reply, /booking lookup cancelled/i);

  const expired = await enterPhone(named.state, database, customer.registered_phone, {
    now: new Date(now.getTime() + 11 * 60 * 1000),
  });
  assert.equal(expired.state.pendingAction, "booking_lookup_name");
  assert.match(expired.reply, /expired/i);
});
