import test from "node:test";
import assert from "node:assert/strict";
import { withTelegramVerificationLimits } from "./helpers/telegramVerificationLimitMock.js";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const {
  advanceTelegramPendingAction,
  formatTelegramVerifiedCustomer,
  formatTelegramSiteVisits,
  handleTelegramGlobalIntent,
  handleTelegramBookingCommand,
  getTelegramMainMenuReplyMarkup,
  isTelegramCustomerVerificationActive,
  listTelegramSiteVisits,
  parseTelegramMenuSelection,
  parseTelegramGlobalIntent,
  parseTelegramYesNo,
  parseTelegramVisitDate,
  parseTelegramVisitTime,
  telegramMainMenuOptions,
  telegramMainMenuWelcome,
  telegramLocalDateTimeToIso,
} = await import("../src/services/telegramConversationService.js");
const {
  normalizeTelegramMobileE164,
  normalizeTelegramPhone,
  verifyTelegramCustomerPhone,
} = await import("../src/services/telegramIdentityService.js");

const fixedNow = new Date("2026-12-19T12:00:00.000Z");
const chatId = "123456789";
const conversationId = "telegram-conversation";
const leadId = "76c4c6a9-9b15-4f2e-bec0-3bd85af7727e";
const propertyId = "1f2c6c79-8df9-4c79-a9a8-19b0f390f0d7";
const verifiedCustomerState = (verifiedUntil) => ({
  customerVerificationVersion: 3,
  verificationMethod: "full_mobile_number",
  verifiedLeadId: leadId,
  verifiedUntil,
});

test("greet_name saves a recognized name and advances without booking verification", async () => {
  for (const [message, expectedName] of [
    ["Ajith", "Ajith"],
    ["I'm Ajith", "Ajith"],
    ["I am Ajith", "Ajith"],
    ["my name is Ajith", "Ajith"],
    ["this is Ajith", "Ajith"],
    ["en peru Ajith", "Ajith"],
  ]) {
    const result = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message,
      now: fixedNow,
      state: {
        filters: { location: "Velachery" },
        pendingAction: "greet_name",
      },
    });
    assert.equal(result.state.customerName, expectedName, message);
    assert.equal(result.state.pendingAction, null, message);
    assert.equal(result.state.customerVerificationVersion, 3, message);
    assert.deepEqual(result.customer, { name: expectedName }, message);
    assert.equal(
      result.reply,
      "Nice to meet you, Ajith! Are you looking to buy or sell a property?",
      message,
    );
    assert.deepEqual(result.state.filters, { location: "Velachery" }, message);
  }
});

test("greet_name rejects property requests instead of saving them as customer names", async () => {
  for (const message of ["2 BHK in Velachery", "I'm looking for a flat"]) {
    const state = {
      filters: {},
      pendingAction: "greet_name",
    };
    const result = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message,
      state,
      now: fixedNow,
    });
    assert.equal(result.state, state, message);
    assert.equal(result.state.customerName, undefined, message);
    assert.equal(result.state.pendingAction, "greet_name", message);
    assert.match(result.reply, /may i know your name/i, message);
  }
});

test("Telegram consent and Chennai date/time parsing handle English and Tamil replies", () => {
  for (const answer of ["yes", "Yeah", "ya", "ok", "sure", "aama", "seri"]) {
    assert.equal(parseTelegramYesNo(answer), "yes", answer);
  }
  for (const answer of ["no", "venam", "illa"]) {
    assert.equal(parseTelegramYesNo(answer), "no", answer);
  }
  assert.equal(parseTelegramYesNo("Tomorrow"), null);
  assert.equal(parseTelegramVisitDate("Tomorrow", fixedNow), "2026-12-20");
  assert.equal(parseTelegramVisitDate("Sunday", fixedNow), "2026-12-20");
  assert.equal(parseTelegramVisitDate("25 Dec", fixedNow), "2026-12-25");
  assert.equal(parseTelegramVisitTime("10:30 AM"), "10:30");
  assert.equal(parseTelegramVisitTime("3 pm"), "15:00");
  assert.equal(telegramLocalDateTimeToIso("2026-12-20", "10:30"), "2026-12-20T05:00:00.000Z");
  assert.equal(normalizeTelegramPhone("+91 98765 43210"), "9876543210");
  assert.equal(normalizeTelegramPhone("09876543210"), "9876543210");
  assert.equal(normalizeTelegramPhone("0091-98765-43210"), "9876543210");
  assert.equal(normalizeTelegramMobileE164("+919444171990"), "+919444171990");
  assert.equal(normalizeTelegramMobileE164("9444171990"), "+919444171990");
  assert.equal(normalizeTelegramMobileE164("919444171990"), "+919444171990");
  assert.equal(normalizeTelegramMobileE164("09444171990"), "+919444171990");
  assert.equal(normalizeTelegramMobileE164("Yes"), null);
  assert.equal(normalizeTelegramMobileE164("12345"), null);
});

test("Telegram main menu maps callback and numbered choices to the same workflows", async () => {
  const markup = getTelegramMainMenuReplyMarkup();
  assert.equal(markup.inline_keyboard.flat().length, 9);
  assert.equal(markup.inline_keyboard[0][0].callback_data, "haven:menu:1");
  assert.equal(markup.inline_keyboard.flat().at(-1).callback_data, "haven:menu:9");
  assert.equal(telegramMainMenuOptions.length, 9);
  assert.match(telegramMainMenuWelcome, /Welcome to HAVEN Property Assistant/);
  for (const option of telegramMainMenuOptions) {
    assert.equal(parseTelegramMenuSelection({
      callbackData: `haven:menu:${option.number}`,
    })?.intent, option.intent);
    assert.equal(parseTelegramMenuSelection({
      message: option.number,
      menuActive: true,
    })?.intent, option.intent);
  }
  assert.equal(parseTelegramMenuSelection({ message: "1", menuActive: false }), null);
  assert.equal(parseTelegramMenuSelection({ callbackData: "other:1" }), null);
});

test("Telegram booking lookup remains identity-verified", async () => {
  assert.equal(parseTelegramGlobalIntent("/menu"), null);
  assert.equal(parseTelegramGlobalIntent("show menu"), null);
  assert.equal(await handleTelegramGlobalIntent({
    intent: "menu",
    chatId,
    state: { filters: {} },
  }), null);
  const bookingLookup = await handleTelegramGlobalIntent({
    intent: "my_bookings",
    chatId,
    state: { filters: {} },
  });
  assert.equal(bookingLookup.state.pendingAction, "booking_lookup_name");
  assert.match(bookingLookup.reply, /registered full name/);
});

test("natural-language menu intents route to the existing Telegram workflows", async () => {
  const expectedIntents = new Map([
    ["Show my booking", "my_bookings"],
    ["New Property Booking", "new_booking"],
    ["Update Existing Booking", "update_booking"],
    ["Site Visit Information", "site_visit_info"],
    ["Search Properties", "search_properties"],
    ["AI Property Recommendation", "property_recommendations"],
    ["I want to change my visit date", "change_visit"],
    ["Cancel my appointment", "cancel_visit"],
    ["AI FAQ Assistant", "faq"],
    ["Talk to a person", "human_assistant"],
    ["Customer Feedback", "customer_feedback"],
  ]);
  for (const [message, expected] of expectedIntents) {
    assert.equal(parseTelegramGlobalIntent(message), expected, message);
  }
  assert.equal(parseTelegramGlobalIntent("/menu"), null);
  assert.equal(parseTelegramGlobalIntent("/menu@ShinecoreBot"), null);
  assert.equal(parseTelegramGlobalIntent("Hi"), null);
  assert.equal(parseTelegramGlobalIntent("How are you?"), null);
  for (const message of [
    "Can you connect with your colleague",
    "talk to someone",
    "connect me to an agent",
    "call your team",
  ]) {
    assert.equal(parseTelegramGlobalIntent(message), "human_assistant", message);
  }

  const bookings = await handleTelegramGlobalIntent({
    intent: "my_bookings",
    chatId,
    state: {},
  });

  assert.equal(bookings.state.pendingAction, "booking_lookup_name");
  assert.match(bookings.reply, /registered full name/);

  const search = await handleTelegramGlobalIntent({
    intent: "search_properties",
    chatId,
    state: {},
  });
  assert.equal(search.state.pendingAction, null);
  assert.equal(search.state.searchPrompt, true);
  assert.match(search.reply, /CRM inventory/);
});

test("site visit menu actions verify identity and distinguish view from cancellation", async () => {
  for (const [intent, expectedAction] of [
    ["site_visit_info", "site_visit_view"],
    ["cancel_visit", "site_visit_cancel"],
  ]) {
    const result = await handleTelegramGlobalIntent({
      intent,
      chatId,
      state: {},
    });
    assert.equal(result.state.pendingAction, "ask_name", intent);
    assert.equal(result.state.pendingAfterVerification, expectedAction, intent);
    assert.equal(result.state.pendingAfterVerificationArguments, "", intent);
    assert.match(result.reply, /What name should I use/i, intent);
  }
});

test("verified Site Visit Information shows visits instead of entering cancellation", async () => {
  const visit = {
    id: "visit-one",
    lead_id: leadId,
    starts_at: "2026-12-20T05:00:00.000Z",
    timezone: "Asia/Kolkata",
    status: "Confirmed",
    property_name: "Porur Heights",
    property_location: "Porur",
    reference: "SV-123456789ABC",
  };
  const database = withTelegramVerificationLimits({
    async query(statement) {
      if (statement.includes("SELECT l.id, l.customer_name,")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Rajesh Kumar", phone: "+919876543210" }] };
      }
      if (statement.includes("SELECT l.id AS lead_id, l.customer_id, l.customer_name,")) {
        return { rowCount: 1, rows: [{ lead_id: leadId, customer_id: "customer-one", customer_name: "Rajesh Kumar", phone: "+919876543210" }] };
      }
      if (statement.includes("FROM site_visits v")) return { rowCount: 1, rows: [visit] };
      throw new Error("Unexpected Site Visit Information verification query.");
    },
  });
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "+919876543210",
    state: {
      pendingAction: "verify_phone_last4",
      pendingAfterVerification: "site_visit_view",
      verificationCandidateLeadIds: [leadId],
      verificationAttempts: 0,
    },
    database,
    linkIdentity: async () => {},
    now: fixedNow,
  });
  assert.match(result.reply, /Your site visits/);
  assert.match(result.reply, /Porur Heights/);
  assert.equal(result.state.pendingAction, null);
  assert.equal(result.state.pendingAfterVerification, null);
});

test("Cancel Visit treats the menu placeholder as no reference", async () => {
  const result = await handleTelegramBookingCommand({
    command: "/cancel",
    argumentsText: "visit",
    chatId,
    state: {},
  });
  assert.equal(result.state.pendingAction, "ask_name");
  assert.equal(result.state.pendingAfterVerification, "site_visit_cancel");
  assert.equal(result.state.pendingAfterVerificationArguments, "");
  assert.match(result.reply, /What name should I use/i);
});

test("verified Cancel Visit confirms one visit and asks the customer to choose among several", async () => {
  const activeUntil = new Date(Date.now() + 60_000).toISOString();
  const visits = [
    { id: "visit-one", reference: "SV-ONE", property_name: "Porur Heights", status: "Confirmed" },
    { id: "visit-two", reference: "SV-TWO", property_name: "Anna Nagar Homes", status: "Pending" },
  ];
  const database = {
    async query(statement) {
      if (statement.includes("SELECT l.id AS lead_id, l.customer_id, l.customer_name,")) {
        return {
          rowCount: 1,
          rows: [{ lead_id: leadId, customer_id: "customer-one", customer_name: "Rajesh Kumar", phone: "+919876543210" }],
        };
      }
      if (statement.includes("FROM site_visits v")) return { rowCount: visits.length, rows: visits };
      throw new Error("Unexpected Telegram cancellation lookup query.");
    },
  };
  const result = await handleTelegramBookingCommand({
    command: "/cancel",
    argumentsText: "visit",
    chatId,
    state: verifiedCustomerState(activeUntil),
    database,
  });
  assert.equal(result.state.pendingAction, "select_cancel_visit");
  assert.match(result.reply, /SV-ONE \(Porur Heights\)/);
  assert.match(result.reply, /SV-TWO \(Anna Nagar Homes\)/);

  const oneVisitResult = await handleTelegramBookingCommand({
    command: "/cancel",
    argumentsText: "visit",
    chatId,
    state: verifiedCustomerState(activeUntil),
    database: {
      async query(statement) {
        if (statement.includes("SELECT l.id AS lead_id, l.customer_id, l.customer_name,")) {
          return {
            rowCount: 1,
            rows: [{ lead_id: leadId, customer_id: "customer-one", customer_name: "Rajesh Kumar", phone: "+919876543210" }],
          };
        }
        if (statement.includes("FROM site_visits v")) return { rowCount: 1, rows: [visits[0]] };
        throw new Error("Unexpected Telegram cancellation lookup query.");
      },
    },
  });
  assert.equal(oneVisitResult.state.pendingAction, "confirm_booking");
  assert.match(oneVisitResult.reply, /Cancel the visit for Porur Heights.*Reply Yes or No/);
});

test("Update Existing Booking routes email and visit changes through customer verification", async () => {
  const update = await handleTelegramGlobalIntent({
    intent: "update_booking",
    chatId,
    state: {},
  });
  assert.equal(update.state.pendingAction, "select_booking_update");

  const email = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "email",
    state: update.state,
    now: fixedNow,
  });
  assert.equal(email.state.pendingAction, "ask_name");
  assert.equal(email.state.pendingAfterVerification, "email_update");

  const visit = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "site visit date/time",
    state: update.state,
    now: fixedNow,
  });
  assert.equal(visit.state.pendingAction, "ask_name");
  assert.equal(visit.state.pendingAfterVerification, "site_visit_reschedule");
});

test("customer feedback is recorded as a CRM activity without exposing contact data", async () => {
  const feedbackPrompt = await handleTelegramGlobalIntent({
    intent: "customer_feedback",
    chatId,
    state: { filters: {} },
  });
  let activityValues;
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Please add more property recommendations.",
    state: feedbackPrompt.state,
    database: {
      async query(statement, values) {
        assert.match(statement, /INSERT INTO crm_activity/);
        activityValues = values;
        return { rowCount: 1, rows: [] };
      },
    },
    now: fixedNow,
  });

  assert.match(result.reply, /feedback has been shared/);
  assert.equal(result.state.pendingAction, null);
  assert.ok(activityValues[0].startsWith(`telegram-feedback:${conversationId}:`));
  assert.equal(activityValues[3], "Customer feedback: Please add more property recommendations.");
  assert.equal(activityValues[4], "telegram");
  assert.equal(activityValues[6], null);
});

test("verified customers can confirm an email-only update and the CRM change is audited", async () => {
  const now = new Date();
  const verifiedUntil = new Date(now.getTime() + 60_000).toISOString();
  const update = await handleTelegramGlobalIntent({
    intent: "update_email",
    chatId,
    state: verifiedCustomerState(verifiedUntil),
  });
  assert.equal(update.state.pendingAction, "customer_email_entry");
  const confirmation = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "RAVI.NEW@EXAMPLE.TEST",
    state: update.state,
    database: {},
    now,
  });
  assert.equal(confirmation.state.pendingAction, "confirm_customer_email_update");
  assert.match(confirmation.reply, /ravi\.new@example\.test/);

  const statements = [];
  const database = {
    async connect() {
      return {
        async query(statement) {
          statements.push(statement);
          if (statement.includes("SELECT id, customer_id, customer_name")) {
            return { rowCount: 1, rows: [{ id: leadId, customer_id: null, customer_name: "Ravi Kumar" }] };
          }
          return { rowCount: 0, rows: [] };
        },
        release() {},
      };
    },
  };
  const saved = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Yes",
    state: confirmation.state,
    database,
    now,
  });
  assert.equal(saved.state.pendingAction, null);
  assert.match(saved.reply, /email address has been updated/);
  assert.ok(statements.some((statement) => statement.includes("UPDATE leads SET email")));
  assert.ok(statements.some((statement) => statement.includes("UPDATE property_reservations")));
  assert.ok(statements.some((statement) => statement.includes("UPDATE deals")));
  assert.ok(statements.some((statement) => statement.includes("INSERT INTO crm_activity")));
});

test("Telegram mobile-number edits are directed to Live Chat", async () => {
  const result = await handleTelegramGlobalIntent({
    intent: "update_mobile",
    chatId,
    state: {},
  });
  assert.match(result.reply, /mobile-number changes must be handled through Live Chat/);
});

test("a pending date step consumes Tomorrow as a date and retains property filters", async () => {
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Tomorrow",
    now: fixedNow,
    state: {
      filters: { location: "Porur" },
      selectedPropertyId: propertyId,
      pendingAction: "ask_visit_date",
      bookingDraft: {
        propertyId,
        propertyName: "Porur Heights",
        propertyCode: "CHN-001",
        phone: "+919876543210",
      },
    },
  });
  assert.equal(result.state.pendingAction, "ask_visit_time");
  assert.equal(result.state.bookingDraft.visitDate, "2026-12-20");
  assert.deepEqual(result.state.filters, { location: "Porur" });
  assert.match(result.reply, /What time would you prefer/);
});

  test("global booking intent takes precedence over a pending date slot", async () => {
    const secondPropertyId = "30c86ca4-9103-4f20-ae2c-2e5e9dd59c5a";
    const rows = [
      { id: propertyId, property_code: "CHN-001", name: "Porur Heights", property_type: "Apartment", location: "Porur", city: "Chennai", full_address: "Porur, Chennai", price: 7500000, bhk: 2, bedrooms: 2, bathrooms: 2, square_feet: 1100, amenities: [], images: [], availability: "Available", furnishing: "Unfurnished" },
      { id: secondPropertyId, property_code: "CHN-002", name: "Anna Nagar Homes", property_type: "Apartment", location: "Anna Nagar", city: "Chennai", full_address: "Anna Nagar, Chennai", price: 9500000, bhk: 3, bedrooms: 3, bathrooms: 2, square_feet: 1400, amenities: [], images: [], availability: "Available", furnishing: "Unfurnished" },
    ];
    const database = {
      async query(statement) {
        if (statement.includes("SELECT COUNT(*)::int AS total")) return { rowCount: 1, rows: [{ total: rows.length }] };
        if (statement.includes("FROM properties")) return { rowCount: rows.length, rows };
        throw new Error("Unexpected property query.");
      },
    };
    const state = {
      pendingAction: "ask_visit_date",
      bookingDraft: { stage: "collecting", propertyId, propertyName: "Porur Heights" },
      lastProperties: [{ id: propertyId, property_code: "CHN-001" }],
      filters: { location: "Porur" },
    };
    const intent = parseTelegramGlobalIntent("Book another property");
    assert.equal(intent, "book_another_property");
    assert.equal(parseTelegramGlobalIntent("Book another property", { isCallback: true }), null);

    const routed = await handleTelegramGlobalIntent({ intent, chatId, state, database });
    assert.equal(routed.state.pendingAction, "select_property_to_book");
    assert.equal(routed.state.bookingDraft, null);
    assert.match(routed.reply, /Choose a property to book/);
  });

  test("a natural date at booking confirmation confirms and replaces the date", async () => {
    let bookingInput;
    const database = {
      async query(statement) {
        if (statement.includes("SELECT l.id AS lead_id, l.customer_id")) {
          return {
            rowCount: 1,
            rows: [{ lead_id: leadId, customer_name: "Ravi Kumar", phone: "+919444171990", email: null }],
          };
        }
        if (statement.includes("FROM lead_identities")) {
          return { rowCount: 1, rows: [{ lead_id: leadId, metadata: { verified: true }, customer_name: "Ravi Kumar", phone: "+919444171990" }] };
        }
        throw new Error("Unexpected confirmation lookup.");
      },
    };
    const result = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "21 Dec",
      now: fixedNow,
      database,
      state: {
        customerName: "Ravi Kumar",
        customerPhone: "+919444171990",
        leadId,
        selectedPropertyId: propertyId,
        pendingAction: "confirm_booking",
        bookingDraft: {
          stage: "confirm_booking",
          propertyId,
          propertyName: "Porur Heights",
          visitDate: "2026-12-20",
          visitTime: "10:30",
          startsAt: "2026-12-20T05:00:00.000Z",
          phone: "+919444171990",
        },
      },
      createVisit: async (data) => {
        bookingInput = data;
        return { id: "0123456789ab", status: "Pending Assignment", reference: "SV-0123456789AB" };
      },
    });
    const completed = await result.afterPersist();
    assert.equal(bookingInput.starts_at, "2026-12-21T05:00:00.000Z");
    assert.match(completed.reply, /Booking ID: SV-0123456789AB/);
  });

  test("phone slot rejects yes, no, and short numbers with one actionable message", async () => {
    for (const message of ["Yes", "No", "12345"]) {
      let verificationCalls = 0;
      const result = await advanceTelegramPendingAction({
        chatId,
        conversationId,
        message,
        state: {
          pendingAction: "ask_phone",
          bookingDraft: { stage: "confirm_booking", propertyId, startsAt: "2026-12-20T05:00:00.000Z" },
        },
        verifyPhone: async () => {
          verificationCalls += 1;
          throw new Error("Invalid phone input must not reach CRM verification.");
        },
      });
      assert.equal(verificationCalls, 0);
      assert.match(result.reply, /^That phone number isn't valid\. Please share your contact using the button below or type a 10-digit mobile number/);
      assert.equal((result.reply.match(/\/cancel/g) || []).length, 1);
      assert.equal(result.state.pendingAction, "ask_phone");
    }
  });

  test("ambiguous full-phone lookup stops the booking flow instead of asking for the same number again", async () => {
    const result = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "9444171990",
      state: {
        pendingAction: "ask_phone",
        customerName: "Ravi Kumar",
        bookingDraft: { stage: "confirm_booking", propertyId, startsAt: "2026-12-20T05:00:00.000Z" },
      },
      verifyPhone: async () => ({ status: "ambiguous" }),
    });

    assert.equal(result.state.pendingAction, null);
    assert.equal(result.state.leadId, null);
    assert.equal(result.state.bookingDraft, null);
    assert.match(result.reply, /couldn't safely identify one CRM record/);
    assert.match(result.reply, /Live Chat/);
    assert.doesNotMatch(result.reply, /phone number|CRM record matches|Ravi Kumar|9444171990/i);
  });

  test("typed existing CRM phone requires contact verification before booking", async () => {
    let verificationInput;
    let bookingInput;
    const database = {
      async query(statement) {
        if (statement.includes("WHERE l.id = $1")) {
          return {
            rowCount: 1,
            rows: [{
              lead_id: leadId,
              customer_id: null,
              customer_name: "Ravi Kumar",
              phone: "+919444171990",
              email: null,
            }],
          };
        }
        throw new Error("Unexpected CRM lookup while completing the phone step.");
      },
    };
    const typed = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "  +91 94441-71990  ",
      state: {
        pendingAction: "ask_phone",
        customerName: "Ravi Kumar",
        bookingDraft: {
          stage: "confirm_booking",
          propertyId,
          propertyName: "Porur Heights",
          startsAt: "2026-12-20T05:00:00.000Z",
        },
      },
      database,
      verifyPhone: async (input) => {
        verificationInput = input;
        return { status: "linked", lead_id: leadId, customer_name: "Ravi Kumar" };
      },
      createVisit: async (input) => {
        bookingInput = input;
        return { id: "0123456789ab", status: "Confirmed", reference: "SV-0123456789AB" };
      },
    });

    assert.equal(verificationInput.phone, "+91 94441-71990");
    assert.equal(verificationInput.linkedVia, "phone_number");
    assert.equal(typed.state.leadId, undefined);
    assert.equal(typed.state.pendingAction, "ask_phone");
    assert.match(typed.reply, /Share my number button to verify ownership/);
    assert.equal(bookingInput, undefined);

    const verified = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "",
      contactPhone: "+919444171990",
      state: typed.state,
      database,
      verifyPhone: async (input) => {
        verificationInput = input;
        return { status: "linked", lead_id: leadId, customer_name: "Ravi Kumar", verified: true };
      },
      createVisit: async (input) => {
        bookingInput = input;
        return { id: "0123456789ab", status: "Confirmed", reference: "SV-0123456789AB" };
      },
    });
    const completed = await verified.afterPersist();
    assert.equal(bookingInput.lead_id, leadId);
    assert.equal(verificationInput.linkedVia, "telegram_contact");
    assert.equal(bookingInput.phone, "+919444171990");
    assert.equal(completed.state.pendingAction, null);
    assert.match(completed.reply, /Booking ID: SV-0123456789AB/);
  });

  test("Telegram contact shares are passed to phone verification distinctly from typed text", async () => {
    let verificationInput;
    const database = {
      async query(statement) {
        if (statement.includes("FROM lead_identities")) {
          return {
            rowCount: 1,
            rows: [{ lead_id: leadId, metadata: {}, customer_name: "Ravi Kumar", phone: "+919444171990" }],
          };
        }
        if (statement.includes("FROM site_visits v")) return { rowCount: 0, rows: [] };
        throw new Error("Unexpected contact-share lookup.");
      },
    };
    const result = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "",
      contactPhone: "+919444171990",
      state: { pendingAction: "ask_phone", customerName: "Ravi Kumar" },
      database,
      verifyPhone: async (input) => {
        verificationInput = input;
        return { status: "created", lead_id: leadId, customer_name: "Ravi Kumar", phone: input.phone };
      },
    });
    assert.equal(verificationInput.phone, "+919444171990");
    assert.equal(verificationInput.linkedVia, "telegram_contact");
    assert.equal(result.state.pendingAction, "ask_name");
    assert.doesNotMatch(result.reply, /Ravi Kumar|Porur|booking|visit/i);
  });

  test("a full booking collects date, time, confirmation, then phone and returns a reference", async () => {
    const property = {
      id: propertyId,
      property_code: "CHN-001",
      name: "Porur Heights",
    };
    const database = {
      async query(statement) {
        if (statement.includes("FROM properties")) {
          return { rowCount: 1, rows: [property] };
        }
        if (statement.includes("SELECT l.id AS lead_id, l.customer_id")) {
          return {
            rowCount: 1,
            rows: [{ lead_id: leadId, customer_name: "Ravi Kumar", phone: "+919080464718", email: "ravi@example.test" }],
          };
        }
        if (statement.includes("FROM lead_identities")) {
          return {
            rowCount: 1,
            rows: [{
              lead_id: leadId,
              metadata: {},
                customer_name: "Deadpool",
              phone: "+919444171990",
              email: null,
            }],
          };
        }
        if (statement.includes("FROM site_visits v")) return { rowCount: 0, rows: [] };
        throw new Error("Unexpected booking lookup.");
      },
    };
    let bookingInput;
    const selected = await handleTelegramBookingCommand({
      command: "/book",
      chatId,
      state: {
        customerName: "Ravi Kumar",
        filters: { location: "Porur" },
        selectedPropertyId: propertyId,
        lastProperties: [{ id: propertyId, property_code: "CHN-001" }],
      },
      database,
    });
    assert.equal(selected.state.pendingAction, "ask_booking_name");
    assert.equal(selected.state.filters.location, "Porur");
    assert.match(selected.reply, /What name and email address should I use for the booking\?/);
    const named = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "Ravi Kumar",
      now: fixedNow,
      state: selected.state,
    });
    assert.equal(named.state.customerName, "Ravi Kumar");
    assert.equal(named.state.pendingAction, "ask_booking_email");
    assert.match(named.reply, /What email address should I use/);
    const emailed = await advanceTelegramPendingAction({
      chatId, conversationId, message: "ravi@example.test", now: fixedNow, state: named.state,
    });
    assert.equal(emailed.state.pendingAction, "ask_visit_date");
    const date = await advanceTelegramPendingAction({
      chatId, conversationId, message: "Tomorrow", now: fixedNow, state: emailed.state,
    });
    assert.equal(date.state.pendingAction, "ask_visit_time");
    const time = await advanceTelegramPendingAction({
      chatId, conversationId, message: "10:30 AM", now: fixedNow, state: date.state,
    });
    assert.equal(time.state.pendingAction, "confirm_booking");
    const confirmed = await advanceTelegramPendingAction({
      chatId, conversationId, message: "Yes", now: fixedNow, state: time.state,
    });
    assert.equal(confirmed.state.pendingAction, "ask_phone");
    let emailRequested = false;
    const phone = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "9080464718",
      now: fixedNow,
      state: confirmed.state,
      database,
      verifyPhone: async (input) => ({
        status: "created",
        lead_id: leadId,
        customer_name: "Ravi Kumar",
        phone: input.phone,
        verified: false,
      }),
      createVisit: async (data) => {
        bookingInput = data;
        return {
          id: "0123456789ab",
          status: "Pending Assignment",
          reference: "SV-0123456789AB",
          property: { name: "Porur Heights", location: "Porur", city: "Chennai" },
          lead: { customer_name: "Ravi Kumar" },
        };
      },
      getEmailDetails: async () => ({
        id: "0123456789ab",
        lead: { customer_name: "Ravi Kumar", email: "ravi@example.test" },
        property: { name: "Porur Heights", location: "Porur, Chennai" },
        reference: "SCX-0123456789AB",
      }),
      submitBookingEmail: async () => {
        emailRequested = true;
        return { status: "Submitted", submittedAt: "2026-12-20T05:00:00.000Z" };
      },
    });
    const completed = await phone.afterPersist();
    assert.equal(bookingInput.phone, "+919080464718");
    assert.equal(bookingInput.starts_at, "2026-12-20T05:00:00.000Z");
    assert.equal(bookingInput.customer_name, "Ravi Kumar");
    assert.equal(bookingInput.email, "ravi@example.test");
    assert.equal(bookingInput.lead_id, leadId);
    assert.equal(bookingInput.telegram_chat_id, chatId);
    assert.equal(bookingInput.identity, undefined);
    assert.equal(bookingInput.source, "Telegram");
    assert.match(completed.reply, /property booking request has been submitted successfully/i);
    assert.match(completed.reply, /Customer: Ravi Kumar/);
    assert.match(completed.reply, /Property: Porur Heights/);
    assert.match(completed.reply, /Location: Porur, Chennai/);
    assert.match(completed.reply, /Booking ID: SV-0123456789AB/);
    assert.match(completed.reply, /Status: Pending Assignment/);
    assert.equal(emailRequested, true);
    assert.match(completed.reply, /accepted by our SMTP server/i);
  });

  test("a persisted Telegram booking submits a confirmation email without blocking on SMTP failure", async () => {
    const database = {
      async query(statement) {
        if (statement.includes("SELECT l.id AS lead_id, l.customer_id")) {
          return {
            rowCount: 1,
            rows: [{
              lead_id: leadId,
              customer_name: "Synthetic New Customer",
              phone: "+919080464718",
              email: "new@example.test",
            }],
          };
        }
        throw new Error("Unexpected CRM lookup.");
      },
    };
    const originalError = console.error;
    console.error = () => {};
    try {
      let emailRequested = false;
      const result = await advanceTelegramPendingAction({
        chatId,
        conversationId,
        message: "9080464718",
        now: fixedNow,
        state: {
          pendingAction: "ask_phone",
          customerName: "Synthetic New Customer",
          bookingDraft: {
            stage: "confirm_booking",
            propertyId,
            propertyName: "Porur Heights",
            customerName: "Synthetic New Customer",
            email: "new@example.test",
            startsAt: "2026-12-20T05:00:00.000Z",
          },
        },
        database,
        verifyPhone: async () => ({
          status: "created",
          lead_id: leadId,
          customer_name: "Synthetic New Customer",
          phone: "+919080464718",
          verified: false,
        }),
        createVisit: async () => ({
          id: "0123456789ab",
          status: "Pending Assignment",
          reference: "SV-0123456789AB",
          property: { name: "Porur Heights", location: "Porur", city: "Chennai" },
          lead: { customer_name: "Synthetic New Customer" },
        }),
        getEmailDetails: async () => ({
          id: "0123456789ab",
          lead: { customer_name: "Synthetic New Customer", email: "new@example.test" },
          property: { name: "Porur Heights", location: "Porur, Chennai" },
          reference: "SCX-0123456789AB",
        }),
        submitBookingEmail: async () => {
          emailRequested = true;
          throw new Error("SMTP unavailable.");
        },
      });
      const completed = await result.afterPersist();
      assert.match(completed.reply, /Booking ID: SV-0123456789AB/);
      assert.match(completed.reply, /Status: Pending Assignment/);
      assert.equal(emailRequested, true);
      assert.match(completed.reply, /could not submit the confirmation email/i);
    } finally {
      console.error = originalError;
    }
  });

  test("typed booking phones search CRM before creating an unverified Telegram lead", async () => {
    const queries = [];
    let savedLead;
    const database = {
      async connect() {
        return {
          async query(statement) {
            queries.push(statement);
            if (statement.includes("SELECT l.id AS lead_id")) return { rowCount: 0, rows: [] };
            return { rowCount: 0, rows: [] };
          },
          release() {},
        };
      },
    };
    const result = await verifyTelegramCustomerPhone({
      chatId,
      conversationId,
      phone: "+919444171990",
      customerName: "Ravi Kumar",
      linkedVia: "phone_number",
      identityMetadata: { verified: true, username: "DEADPOOL" },
      database,
      saveLead: async (data) => {
        savedLead = data;
        return { id: leadId, customer_name: "Ravi Kumar" };
      },
    });

    test("/mybookings lists only visits for the active verified lead", async () => {
      const visit = {
        property_name: "Porur Heights",
        property_location: "Porur",
        starts_at: "2026-12-20T05:30:00.000Z",
        status: "Confirmed",
        reference: "SV-0123456789AB",
      };
      const database = {
        async query(statement) {
          if (statement.includes("FROM leads l")) return { rowCount: 1, rows: [{ lead_id: leadId, customer_name: "Ravi Kumar" }] };
          if (statement.includes("FROM site_visits v")) return { rowCount: 1, rows: [visit] };
          throw new Error("Unexpected /mybookings query.");
        },
      };

      const result = await handleTelegramBookingCommand({
        command: "/mybookings",
        chatId,
        state: verifiedCustomerState(new Date(Date.now() + 60_000).toISOString()),
        database,
      });

      assert.match(result.reply, /Porur Heights \| Porur/);
      assert.match(result.reply, /Status: Confirmed/);
      assert.match(result.reply, /Reference: SV-0123456789AB/);
      assert.doesNotMatch(result.reply, /CHN-001|Assigned employee|Porur Heights.*ID:/);
    });
    assert.equal(result.status, "created");
    assert.equal(result.phone, "+919444171990");
    assert.equal(result.verified, false);
    assert.equal(savedLead.phone, "+919444171990");
    assert.equal(savedLead.identity, undefined);
    assert.equal(queries.some((statement) => statement.includes("SELECT l.id AS lead_id")), true);
  });

  test("a typed full phone does not verify or expose an existing CRM customer", async () => {
    const statements = [];
    const database = {
      async connect() {
        return {
          async query(statement) {
            statements.push(statement);
            if (statement.includes("SELECT l.id AS lead_id")) {
              return {
                rowCount: 1,
                rows: [{
                  lead_id: leadId,
                  customer_id: null,
                  customer_name: "Ravi Kumar",
                  phone: "+919444171990",
                  email: null,
                }],
              };
            }
            return { rowCount: 0, rows: [] };
          },
          release() {},
        };
      },
    };

    const result = await verifyTelegramCustomerPhone({
      chatId,
      conversationId,
      phone: "9444171990",
      customerName: "Ravi Kumar",
      linkedVia: "phone_number",
      database,
    });

    assert.deepEqual(result, { status: "linked", lead_id: leadId, verified: false });
    assert.equal(statements.some((statement) => statement.includes("INSERT INTO lead_identities")), false);
    assert.equal(statements.some((statement) => statement.includes("DELETE FROM leads")), false);
  });

  test("/mybookings verification never falls through to phone-based lead creation", async () => {
    const database = {
      async query(statement) {
        if (statement.includes("FROM lead_identities")) {
          return { rowCount: 0, rows: [] };
        }
        if (statement.includes("FROM leads l")) return { rowCount: 0, rows: [] };
        throw new Error("Unexpected verification query.");
      },
    };
    const nameStep = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "Ravi Kumar",
      state: { pendingAction: "ask_name", verificationOnly: true },
      database,
    });
    assert.equal(nameStep.state.pendingAction, null);
    assert.match(nameStep.reply, /couldn't find a CRM record/);
    assert.match(nameStep.reply, /\/book/);
    let createIfMissing;
    const phoneStep = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "9444171990",
      state: nameStep.state,
      database,
      verifyPhone: async (input) => {
        createIfMissing = input.createIfMissing;
        return { status: "unmatched" };
      },
    });
    assert.equal(createIfMissing, undefined);
    assert.equal(phoneStep.state.pendingAction, null);
  });
test("typed CRM names ignore Telegram profile identity and ask for the registered phone's last four digits", async () => {
  const database = {
    async query(statement) {
      if (statement.includes("FROM leads l")) {
        return { rowCount: 1, rows: [{
          id: "c07b7fda-6652-4c4a-9c7d-41c07912e7b0",
          customer_name: "Ravi Kumar",
          phone: "+919876543210",
          email: "ravi@example.test",
          hint_location: "Porur",
          hint_month: "Dec 2026",
        }] };
      }
      throw new Error("Unexpected CRM lookup.");
    },
  };
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Ravi Kumar",
    state: { pendingAction: "ask_name", telegramDisplayName: "DEADPOOL", customerName: "DEADPOOL" },
    database,
  });
  assert.equal(result.state.pendingAction, "verify_phone_last4");
  assert.equal(result.state.verificationCandidateLeadIds[0], "c07b7fda-6652-4c4a-9c7d-41c07912e7b0");
  assert.match(result.reply, /complete registered Indian mobile number/i);
  assert.doesNotMatch(result.reply, /Ravi|DEADPOOL|ravi@example|9876/i);
  assert.doesNotMatch(JSON.stringify(result), /ravi@example|9876543210/);
});

test("multiple lead and booking-name matches never reveal customer names before phone verification", async () => {
  const database = {
    async query(statement) {
      if (statement.includes("FROM leads l")) {
        assert.match(statement, /property_reservations/);
        assert.match(statement, /LOWER\(BTRIM\(r\.customer_name\)\)/);
        assert.match(statement, /FROM deals d/);
        assert.match(statement, /COALESCE\(d\.customer_name, ''\)/);
        return {
          rowCount: 2,
          rows: [
            { id: leadId, phone: "+919876543210" },
            { id: propertyId, phone: "+919876543211" },
            { id: "third-lead", phone: "+919876543212" },
          ],
        };
      }
      throw new Error("Unexpected CRM lookup.");
    },
  };
  const matches = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Ravi",
    state: { pendingAction: "ask_name", filters: {} },
    database,
  });
  assert.equal(matches.state.pendingAction, "verify_phone_last4");
  assert.deepEqual(matches.state.verificationCandidateLeadIds, [leadId, propertyId, "third-lead"]);
  assert.match(matches.reply, /complete registered Indian mobile number/i);
  assert.doesNotMatch(matches.reply, /Ravi Kumar|Porur|Anna Nagar|9876|[0-9a-f]{8}-[0-9a-f-]{27}/i);
});

test("a name stored only on a reservation resolves to that reservation's CRM lead", async () => {
  const bookedLeadId = "c07b7fda-6652-4c4a-9c7d-41c07912e7b0";
  const database = {
    async query(statement) {
      assert.match(statement, /EXISTS\s*\(\s*SELECT 1 FROM property_reservations r/);
      assert.match(statement, /LOWER\(BTRIM\(r\.customer_name\)\)/);
      return {
        rowCount: 1,
        rows: [{
          id: bookedLeadId,
          phone: "+919876543210",
        }],
      };
    },
  };
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Booked Customer Name",
    state: { pendingAction: "ask_name" },
    database,
  });
  assert.equal(result.state.pendingAction, "verify_phone_last4");
  assert.deepEqual(result.state.verificationCandidateLeadIds, [bookedLeadId]);
  assert.match(result.reply, /complete registered Indian mobile number/i);
});

test("missing CRM phone and unmatched names never fall back to Telegram identity or create a lead", async () => {
  for (const rows of [
    [{ id: leadId, customer_name: "Ravi Kumar", phone: null }],
    [],
  ]) {
    const database = {
      async query(statement) {
        if (statement.includes("FROM leads l")) return { rowCount: rows.length, rows };
        throw new Error("Unexpected CRM lookup.");
      },
    };
    const result = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: "Ravi",
      state: { pendingAction: "ask_name", telegramDisplayName: "DEADPOOL" },
      database,
    });
    assert.equal(result.state.pendingAction, null);
    assert.match(result.reply, rows.length ? /no registered mobile number/ : /couldn't find a CRM record/);
    assert.doesNotMatch(result.reply, /DEADPOOL|9876543210|ravi@example/i);
  }
});

test("booking name collection proceeds to date before collecting a phone", async () => {
  const database = {
    async query(statement) {
      if (statement.includes("FROM lead_identities")) return { rowCount: 0, rows: [] };
      if (statement.includes("FROM leads l")) return { rowCount: 0, rows: [] };
      throw new Error("Unexpected CRM lookup.");
    },
  };
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Ravi",
    state: {
      pendingAction: "ask_name",
      bookingDraft: { stage: "collecting", propertyId, propertyName: "Porur Heights" },
    },
    database,
  });
  assert.equal(result.state.pendingAction, "ask_visit_date");
  assert.match(result.reply, /What date would you prefer/);
});

test("four-digit inputs fail closed and three incorrect full numbers trigger a persistent cooldown", async () => {
  const database = withTelegramVerificationLimits({
    async query(statement) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Ravi Kumar", phone: "+919876543210" }] };
      }
      throw new Error("Unexpected CRM verification query.");
    },
  });
  let state = {
    pendingAction: "verify_phone_last4",
    customerName: "Ravi Kumar",
    verificationCandidateLeadIds: [leadId],
    verificationAttempts: 0,
    bookingDraft: null,
  };
  let result;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    result = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: attempt === 1 ? "3210" : `900000000${attempt}`,
      state,
      database,
      now: fixedNow,
    });
    state = result.state;
    assert.doesNotMatch(result.reply, /booking|visit|email|property/i);
    if (attempt === 1) {
      assert.match(result.reply, /complete registered Indian mobile number.*2 attempts left/i);
      assert.equal(state.pendingAction, "verify_phone_last4");
    }
    if (attempt === 2) assert.match(result.reply, /1 attempt left/i);
  }
  assert.equal(state.pendingAction, null);
  assert.match(result.reply, /10 minutes.*\/human/);
  assert.equal(state.verificationLockedUntil, "2026-12-19T12:10:00.000Z");
  assert.equal(state.verifiedLeadId, null);
});

test("restarting a customer lookup cannot reset the persisted verification cooldown", async () => {
  const database = withTelegramVerificationLimits({
    async query(statement) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Ravi Kumar", phone: "+919876543210" }] };
      }
      if (statement.includes("FROM leads l")) {
        return {
          rowCount: 1,
          rows: [{
            id: leadId,
            phone: "+919876543210",
          }],
        };
      }
      throw new Error("Unexpected CRM verification query.");
    },
  });
  let state = {
    pendingAction: "verify_phone_last4",
    verificationCandidateLeadIds: [leadId],
    verificationAttempts: 0,
  };
  for (const phone of ["9000000001", "9000000002", "9000000003"]) {
    const failed = await advanceTelegramPendingAction({
      chatId,
      conversationId,
      message: phone,
      state,
      database,
      now: fixedNow,
    });
    state = failed.state;
  }
  assert.equal(state.verificationLockedUntil, "2026-12-19T12:10:00.000Z");

  const restartedNameStep = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Ravi Kumar",
    state: { pendingAction: "ask_name", verificationAttempts: 0 },
    database,
    now: fixedNow,
  });
  const blocked = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "+91 9876543210",
    state: restartedNameStep.state,
    database,
    now: fixedNow,
  });
  assert.match(blocked.reply, /Too many incorrect attempts/);
  assert.doesNotMatch(blocked.reply, /Ravi Kumar|booking|visit|email|property/i);
});

test("complete mobile verification returns only the selected lead's real booking records", async () => {
  const recordId = "c07b7fda-6652-4c4a-9c7d-41c07912e7b0";
  const database = withTelegramVerificationLimits({
    async query(statement, values = []) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        assert.deepEqual(values, [[recordId]]);
        return {
          rowCount: 1,
          rows: [{
            id: recordId,
            customer_name: "Ravi Kumar",
            phone: "+91 (987) 654-3210",
            email: "ravi@example.test",
          }],
        };
      }
      if (statement.includes("FROM property_reservations r")) {
        assert.deepEqual(values, [recordId]);
        return {
          rowCount: 2,
          rows: [
            {
              record_type: "Booking",
              property_name: "Premium 3 BHK Apartment",
              property_location: "Porur, Chennai",
              record_date: "2026-12-20",
              status: "Confirmed",
              reference: null,
            },
            {
              record_type: "Site visit",
              property_name: "Premium 3 BHK Apartment",
              property_location: "Porur, Chennai",
              record_date: "2026-12-21T05:30:00.000Z",
              status: "Confirmed",
              reference: "SV-C07B7FDA6652",
            },
          ],
        };
      }
      throw new Error("Unexpected CRM verification query.");
    },
  });
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "+91 (987) 654-3210",
    state: {
      pendingAction: "verify_phone_last4",
      customerName: "Ravi",
      verificationCandidateLeadIds: [recordId],
      verificationAttempts: 0,
    },
    database,
    linkIdentity: async (input) => {
      assert.equal(input.leadId, recordId);
      assert.equal(input.identityMetadata.customer_verification_expires_at, "2026-12-19T12:10:00.000Z");
      assert.equal(input.allowVerifiedCustomerSwitch, true);
      return { lead_id: recordId, customer_name: "Ravi Kumar" };
    },
    now: fixedNow,
  });

  assert.equal(result.state.verifiedLeadId, recordId);
  assert.equal(result.state.verifiedUntil, "2026-12-19T12:10:00.000Z");
  assert.equal(result.reply, formatTelegramVerifiedCustomer(
    { customer_name: "Ravi Kumar" },
    [
      {
        record_type: "Booking",
        property_name: "Premium 3 BHK Apartment",
        property_location: "Porur, Chennai",
        record_date: "2026-12-20",
        status: "Confirmed",
        reference: null,
      },
      {
        record_type: "Site visit",
        property_name: "Premium 3 BHK Apartment",
        property_location: "Porur, Chennai",
        record_date: "2026-12-21T05:30:00.000Z",
        status: "Confirmed",
        reference: "SV-C07B7FDA6652",
      },
    ],
  ));
  assert.match(result.reply, /Customer Name: Ravi Kumar/);
  assert.match(result.reply, /Verification: Successful/);
  assert.match(result.reply, /Associated Property: Premium 3 BHK Apartment/);
  assert.match(result.reply, /Location: Porur, Chennai/);
  assert.match(result.reply, /Status: Confirmed/);
  assert.doesNotMatch(result.reply, /9876543210|ravi@example|c07b7fda-6652-4c4a-9c7d-41c07912e7|SV-C07B7FDA6652|Assigned employee|Property ID/);
});

test("a missing registered phone during verification fails safely", async () => {
  const database = withTelegramVerificationLimits({
    async query(statement) {
      if (statement.includes("WHERE l.id = ANY($1::uuid[])")) {
        return { rowCount: 1, rows: [{ id: leadId, customer_name: "Customer", phone: null }] };
      }
      throw new Error("Booking records should not be queried for an unverified customer.");
    },
  });
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "9876543210",
    state: {
      pendingAction: "verify_phone_last4",
      verificationCandidateLeadIds: [leadId],
      verificationAttempts: 0,
    },
    database,
    now: fixedNow,
  });
  assert.equal(result.state.pendingAction, null);
  assert.equal(result.state.verifiedLeadId, undefined);
  assert.match(result.reply, /no registered mobile number is on file/i);
});

test("verified customers with no booking or visit receive a safe empty result", () => {
  const reply = formatTelegramVerifiedCustomer({ customer_name: "Synthetic Customer" }, []);
  assert.match(reply, /Verification: Successful/);
  assert.match(reply, /No bookings found/);
});

test("verified Telegram customer sessions expire after inactivity and visit commands require a session", async () => {
  const activeUntil = new Date(Date.now() + 60_000).toISOString();
  assert.equal(isTelegramCustomerVerificationActive(verifiedCustomerState(activeUntil)), true);
  assert.equal(isTelegramCustomerVerificationActive({
    customerVerificationVersion: 3,
    verificationMethod: "telegram_contact",
    verifiedLeadId: leadId,
    verifiedUntil: activeUntil,
  }), true);
  assert.equal(isTelegramCustomerVerificationActive({
    customerVerificationVersion: 3,
    verificationMethod: "telegram_booking_lookup_phone_last4",
    verifiedLeadId: leadId,
    verifiedUntil: activeUntil,
  }), true);
  assert.equal(isTelegramCustomerVerificationActive({
    customerVerificationVersion: 3,
    verificationMethod: "full_mobile_number",
    verifiedLeadId: leadId,
    verifiedUntil: new Date(Date.now() - 1).toISOString(),
  }), false);
  assert.equal(isTelegramCustomerVerificationActive({
    customerVerificationVersion: 2,
    verifiedLeadId: leadId,
    verifiedUntil: activeUntil,
  }), false);

  let visitQueryCount = 0;
  const database = {
    async query(statement) {
      if (statement.includes("FROM leads l")) {
        return { rowCount: 1, rows: [{ lead_id: leadId, customer_id: null, customer_name: "Ravi Kumar" }] };
      }
      if (statement.includes("FROM site_visits v")) {
        visitQueryCount += 1;
        return {
          rowCount: 1,
          rows: [{
            id: "c07b7fda-6652-4c4a-9c7d-41c07912e7b0",
            property_name: "Porur Heights",
            property_location: "Porur",
            starts_at: "2026-12-20T05:00:00.000Z",
            status: "Confirmed",
            reference: "SV-C07B7FDA6652",
          }],
        };
      }
      throw new Error("Unexpected site visit query.");
    },
  };
  const denied = await handleTelegramBookingCommand({
    command: "/myvisits",
    chatId,
    state: {},
    database,
  });
  assert.equal(denied.state.pendingAction, "ask_name");
  assert.match(denied.reply, /What name should I use/);
  assert.equal(visitQueryCount, 0);

  const allowed = await handleTelegramBookingCommand({
    command: "/myvisits",
    chatId,
    state: verifiedCustomerState(activeUntil),
    database,
  });
  assert.match(allowed.reply, /Porur Heights \| Porur/);
  assert.doesNotMatch(allowed.reply, /Assigned employee|Property ID|CHN-001/);
  assert.equal(visitQueryCount, 1);
});

test("booking confirmation creates a Telegram site visit through the CRM service", async () => {
  let bookingInput;
  const database = {
    async query(statement) {
      if (statement.includes("SELECT l.id AS lead_id, l.customer_id")) {
        return {
          rowCount: 1,
          rows: [{ lead_id: leadId, customer_name: "Ravi Kumar", phone: "+919876543210", email: null }],
        };
      }
      throw new Error("Unexpected booking lead lookup.");
    },
  };
  const state = {
    filters: { location: "Porur" },
    leadId,
    customerName: "Ravi Kumar",
    selectedPropertyId: propertyId,
    pendingAction: "confirm_booking",
    bookingDraft: {
      stage: "confirm_booking",
      propertyId,
      propertyName: "Porur Heights",
      propertyCode: "CHN-001",
      customerName: "Ravi Kumar",
      phone: "+919876543210",
      visitDate: "2026-12-20",
      visitTime: "10:30",
      startsAt: "2026-12-20T05:00:00.000Z",
    },
  };
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Yes",
    state,
    database,
    createVisit: async (data, options) => {
      bookingInput = { data, options };
      return {
        id: "c07b7fda-6652-4c4a-9c7d-41c07912e7b0",
        status: "Pending Assignment",
        reference: "SV-C07B7FDA6652",
      };
    },
  });
  const completed = await result.afterPersist();
  assert.equal(bookingInput.data.lead_id, leadId);
  assert.equal(bookingInput.data.property_id, propertyId);
  assert.equal(bookingInput.data.source, "Telegram");
  assert.equal(bookingInput.data.timezone, "Asia/Kolkata");
  assert.equal(bookingInput.data.starts_at, state.bookingDraft.startsAt);
  assert.equal(bookingInput.options.database, database);
  assert.match(completed.reply, /property booking request has been submitted successfully/i);
  assert.match(completed.reply, /Booking ID: SV-C07B7FDA6652/);
  assert.match(completed.reply, /Status: Pending Assignment/);
  assert.equal(completed.state.pendingAction, null);
});

test("verified Telegram booking validation reports the existing CRM visit", async () => {
  let bookingOptions;
  const database = {
    async query(statement) {
      if (statement.includes("SELECT l.id AS lead_id, l.customer_id")) {
        return {
          rowCount: 1,
          rows: [{ lead_id: leadId, customer_name: "Ravi Kumar", phone: "+919876543210", email: null }],
        };
      }
      throw new Error("Unexpected booking lead lookup.");
    },
  };
  const state = {
    leadId,
    customerName: "Ravi Kumar",
    selectedPropertyId: propertyId,
    pendingAction: "confirm_booking",
    bookingDraft: {
      stage: "confirm_booking",
      propertyId,
      propertyName: "Porur Heights",
      customerName: "Ravi Kumar",
      phone: "+919876543210",
      customerVerified: true,
      startsAt: "2026-12-20T05:00:00.000Z",
    },
  };
  const result = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Yes",
    state,
    database,
    createVisit: async (_data, options) => {
      bookingOptions = options;
      return {
        already_booked: true,
        existing_booking: {
          property_name: "Porur Heights",
          starts_at: "2026-12-19T05:00:00.000Z",
          status: "Confirmed",
          reference: "SV-EXISTING",
        },
      };
    },
  });
  const completed = await result.afterPersist();

  assert.equal(bookingOptions.allowCustomerWideLookup, true);
  assert.match(completed.reply, /already have an active site visit for Porur Heights/);
  assert.match(completed.reply, /Status: Confirmed/);
  assert.match(completed.reply, /Reference: SV-EXISTING/);
});

test("/book offers search-visible properties and keeps a selected property in the active booking", async () => {
  const secondPropertyId = "30c86ca4-9103-4f20-ae2c-2e5e9dd59c5a";
  const rows = [
    { id: propertyId, property_code: "CHN-001", name: "Porur Heights", property_type: "Apartment", location: "Porur", city: "Chennai", full_address: "Porur, Chennai", price: 7500000, bhk: 2, bedrooms: 2, bathrooms: 2, square_feet: 1100, amenities: [], images: [], availability: "Available", furnishing: "Unfurnished", is_demo: true },
    { id: secondPropertyId, property_code: "CHN-002", name: "Anna Nagar Homes", property_type: "Apartment", location: "Anna Nagar", city: "Chennai", full_address: "Anna Nagar, Chennai", price: 9500000, bhk: 3, bedrooms: 3, bathrooms: 2, square_feet: 1400, amenities: [], images: [], availability: "Available", furnishing: "Unfurnished" },
  ];
  const database = {
    async query(statement, values = []) {
      if (statement.includes("SELECT COUNT(*)::int AS total")) return { rowCount: 1, rows: [{ total: rows.length }] };
      if (statement.includes("FROM properties")) {
        const result = statement.includes("WHERE id = $1")
          ? rows.filter((row) => row.id === values[0])
          : rows;
        return { rowCount: result.length, rows: result };
      }
      throw new Error("Unexpected property query.");
    },
  };
  const command = await handleTelegramBookingCommand({
    command: "/book",
    chatId,
    state: { filters: {}, lastProperties: [] },
    database,
  });
  assert.equal(command.state.pendingAction, "select_property_to_book");
  assert.match(command.reply, /1\. Porur Heights.*2\. Anna Nagar Homes/s);
  const selected = await advanceTelegramPendingAction({
    chatId,
    conversationId,
    message: "Option 2",
    state: command.state,
    database,
  });
  assert.equal(selected.state.selectedPropertyId, secondPropertyId);
  assert.equal(selected.state.pendingAction, "ask_booking_name");
  assert.equal(selected.state.bookingDraft.stage, "collecting");
  assert.match(selected.reply, /Anna Nagar Homes.*What name and email address should I use for the booking/);
  const resumed = await handleTelegramBookingCommand({
    command: "/book",
    chatId,
    state: selected.state,
    database,
  });
  assert.match(resumed.reply, /already in progress/);
  assert.equal(resumed.state.bookingDraft.propertyId, secondPropertyId);
  assert.equal(resumed.state.pendingAction, "ask_booking_name");
});

test("/book resolves a CRM property UUID and rejects an unavailable UUID", async () => {
  const property = {
    id: propertyId,
    property_code: "CHN-001",
    name: "Porur Heights",
    property_type: "Apartment",
    location: "Porur",
    city: "Chennai",
    full_address: "Porur, Chennai",
    price: 7500000,
    amenities: [],
    images: [],
    availability: "Available",
    furnishing: "Unfurnished",
  };
  const database = {
    async query(statement, values = []) {
      if (statement.includes("WHERE id = $1")) {
        return values[0] === propertyId
          ? { rowCount: 1, rows: [property] }
          : { rowCount: 0, rows: [] };
      }
      throw new Error("Unexpected property query.");
    },
  };
  const selected = await handleTelegramBookingCommand({
    command: "/book",
    argumentsText: propertyId,
    chatId,
    state: {},
    database,
  });
  assert.equal(selected.state.bookingDraft.propertyId, propertyId);
  assert.equal(selected.state.pendingAction, "ask_booking_name");

  const unavailable = await handleTelegramBookingCommand({
    command: "/book",
    argumentsText: "00000000-0000-4000-8000-000000000000",
    chatId,
    state: {},
    database,
  });
  assert.match(unavailable.reply, /couldn't find that available property/i);
  assert.equal(unavailable.state.selectedPropertyId, null);
});

test("visit output is scoped to the verified lead and omits internal identifiers", async () => {
  let visitQueryCount = 0;
  const database = {
    async query(statement) {
      if (statement.includes("FROM leads l")) {
        return { rowCount: 1, rows: [{ lead_id: leadId, customer_id: null, customer_name: "Ravi Kumar" }] };
      }
      if (statement.includes("FROM site_visits v")) {
        visitQueryCount += 1;
        return {
          rowCount: 1,
          rows: [{
            id: "c07b7fda-6652-4c4a-9c7d-41c07912e7b0",
            property_id: propertyId,
            source_property_id: propertyId,
            property_name: "Porur Heights",
            property_location: "Porur",
            property_code: "CHN-001",
            starts_at: "2026-12-20T05:00:00.000Z",
            status: "Pending Assignment",
            assigned_to_name: null,
            reference: "SV-C07B7FDA6652",
          }],
        };
      }
      throw new Error("Unexpected site visit query.");
    },
  };
  const { visits } = await listTelegramSiteVisits(chatId, { leadId, database });
  const text = formatTelegramSiteVisits(visits);
  assert.match(text, /Porur Heights \| Porur/);
  assert.match(text, /Status: Pending/);
  assert.doesNotMatch(text, /CHN-001|Property ID|Assigned employee|c07b7fda-6652-4c4a-9c7d-41c07912e7b0/i);

  const denied = await handleTelegramBookingCommand({
    command: "/myvisits",
    chatId,
    state: {},
    database,
  });

  assert.match(denied.reply, /What name should I use/);
  assert.equal(visitQueryCount, 1);

  const command = await handleTelegramBookingCommand({
    command: "/myvisits",
    chatId,
    state: verifiedCustomerState(new Date(Date.now() + 60_000).toISOString()),
    database,
  });
  assert.match(command.reply, /Your site visits/);
  assert.equal(visitQueryCount, 2);
});

test("/booking starts the existing verified CRM booking lookup", async () => {
  const result = await handleTelegramBookingCommand({
    command: "/booking",
    chatId,
    state: { pendingAction: "confirm_booking", bookingDraft: { propertyId } },
    database: { async query() { throw new Error("Booking lookup should prompt before querying."); } },
  });
  assert.equal(result.state.pendingAction, "booking_lookup_name");
  assert.match(result.reply, /enter your registered full name/i);
});

test("verified visit lookup never expands to other leads linked to the Telegram account", async () => {
  const websiteVisit = {
    id: "website-visit",
    lead_id: leadId,
    property_id: propertyId,
    property_name: "Porur Heights",
    property_location: "Porur",
    starts_at: "2030-12-20T05:00:00.000Z",
    status: "Confirmed",
    reference: "SV-WEBSITE",
  };
  const calls = [];
  const database = {
    async query(statement, values = []) {
      calls.push({ statement, values });
      if (statement.includes("FROM leads l")) {
        return { rowCount: 1, rows: [{ lead_id: leadId, customer_name: "Ravi Kumar" }] };
      }
      if (statement.includes("FROM site_visits v")) {
        assert.deepEqual(values, [leadId, null]);
        assert.match(statement, /v\.lead_id = \$1 OR \(\$2::uuid IS NOT NULL AND visit_lead\.customer_id = \$2\)/);
        return { rowCount: 1, rows: [websiteVisit] };
      }
      throw new Error("Unexpected CRM booking lookup.");
    },
  };

  const { visits } = await listTelegramSiteVisits(chatId, { leadId, database });
  assert.deepEqual(visits, [websiteVisit]);
  const query = calls.find(({ statement }) => statement.includes("FROM site_visits v"));
  assert.deepEqual(query.values, [leadId, null]);

  const command = await handleTelegramBookingCommand({
    command: "/myvisits",
    chatId,
    state: verifiedCustomerState(new Date(Date.now() + 60_000).toISOString()),
    database,
  });
  assert.match(command.reply, /Porur Heights \| Porur/);
  assert.match(command.reply, /Reference: SV-WEBSITE/);
  assert.doesNotMatch(command.reply, /Sales Employee|Property ID|website-visit/);
});

test("verified visit lookup includes other CRM leads attached to the same customer", async () => {
  const customerId = "9a7b6c5d-4e3f-4a2b-8c1d-0e9f8a7b6c5d";
  const siblingVisit = {
    id: "sibling-visit",
    lead_id: "23c4c6a9-9b15-4f2e-bec0-3bd85af7727e",
    property_id: propertyId,
    property_name: "Anna Nagar Homes",
    property_location: "Anna Nagar",
    starts_at: "2030-12-20T05:00:00.000Z",
    status: "Confirmed",
    reference: "SV-SIBLING",
  };
  let visitQueryValues;
  const database = {
    async query(statement, values = []) {
      if (statement.includes("FROM leads l")) {
        return {
          rowCount: 1,
          rows: [{
            lead_id: leadId,
            customer_id: customerId,
            customer_name: "Ravi Kumar",
          }],
        };
      }
      if (statement.includes("FROM site_visits v")) {
        visitQueryValues = values;
        assert.match(statement, /visit_lead\.customer_id = \$2/);
        return { rowCount: 1, rows: [siblingVisit] };
      }
      throw new Error("Unexpected CRM booking lookup.");
    },
  };

  const { visits } = await listTelegramSiteVisits(chatId, { leadId, database });
  assert.deepEqual(visitQueryValues, [leadId, customerId]);
  assert.deepEqual(visits, [siblingVisit]);
});
