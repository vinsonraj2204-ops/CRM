import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const {
  classifyTelegramMessage,
  extractTelegramFilters,
  formatTelegramPrice,
  formatTelegramPropertyDetails,
  formatTelegramInvalidLocationReply,
  formatTelegramUnsupportedCityReply,
  formatTelegramPromptReply,
  formatTelegramGreetingReply,
  parseTelegramGreetingName,
  shouldInterruptTelegramGreetingName,
  formatTelegramInventoryReply,
  getAvailableChennaiLocalities,
  getUnsupportedListedCity,
  isTelegramResetMessage,
  matchTelegramLocation,
  parseTelegramPropertyReference,
  resolveTelegramSearchState,
  searchTelegramProperties,
  shouldSearchTelegramProperties,
} = await import("../src/services/telegramMessageService.js");

const now = new Date("2026-03-20T12:00:00.000Z");

test("greetings are classified without allowing a property query", () => {
  const intent = classifyTelegramMessage("Hi");
  assert.equal(intent.intent, "greeting");
  assert.deepEqual(intent.filters, {});
  assert.equal(shouldSearchTelegramProperties(intent.intent, intent.filters), false);
  const greeting = formatTelegramPromptReply(intent.intent);
  assert.match(greeting, /welcome to haven real estate/i);
  assert.match(greeting, /how can i help you today/i);
  assert.match(greeting, /may i know your name/i);
  const unrelated = classifyTelegramMessage("Can you tell me more about your process?");
  assert.equal(unrelated.intent, "other");
  assert.equal(shouldSearchTelegramProperties(unrelated.intent, unrelated.filters), false);
  assert.equal(classifyTelegramMessage("What's your process?").intent, "other");
  assert.equal(classifyTelegramMessage("Yeah").filters.location, undefined);
  assert.equal(classifyTelegramMessage("Yeah").intent, "other");
});

test("Telegram greeting name parsing accepts named replies and rejects property requests", () => {
  for (const [message, expected] of [
    ["Ajith", "Ajith"],
    ["I'm Ajith", "Ajith"],
    ["I am Ajith", "Ajith"],
    ["my name is Ajith", "Ajith"],
    ["this is Ajith", "Ajith"],
    ["en peru Ajith", "Ajith"],
  ]) {
    assert.equal(parseTelegramGreetingName(message), expected, message);
  }
  for (const message of [
    "I'm looking for a flat",
    "2 BHK in Velachery",
    "/book",
    "/human",
    "Hi",
  ]) {
    assert.equal(parseTelegramGreetingName(message), null, message);
  }
  const searchWithoutLocation = classifyTelegramMessage("I'm looking for a flat");
  assert.equal(searchWithoutLocation.intent, "property_search");
  assert.equal(searchWithoutLocation.filters.location, undefined);
  assert.equal(formatTelegramGreetingReply("Ajith"), "Hi! Welcome to HAVEN Real Estate. How can I help you today?");
  assert.doesNotMatch(formatTelegramGreetingReply("Ajith"), /may i know your name/i);
});

test("greeting name collection yields to commands and property requests", () => {
  assert.equal(shouldInterruptTelegramGreetingName("I'm Ajith", {
    intent: "property_search",
  }), false);
  assert.equal(shouldInterruptTelegramGreetingName("2 BHK in Velachery", {
    intent: "property_search",
  }), true);
  assert.equal(shouldInterruptTelegramGreetingName("I'm looking for a flat", {
    intent: "property_search",
  }), true);
  assert.equal(shouldInterruptTelegramGreetingName("/book", {
    parsedCommand: { name: "/book" },
  }), true);
  assert.equal(shouldInterruptTelegramGreetingName("/human", {
    parsedCommand: { name: "/human" },
  }), true);
});

test("a known customer name survives Telegram state hydration and is not requested again", () => {
  const persistedState = {
    customerName: "Ajith",
    customerVerificationVersion: 3,
    pendingAction: null,
    updated_at: now.toISOString(),
    filters: {},
  };
  const refreshedState = resolveTelegramSearchState({
    message: "Hi",
    storedState: persistedState,
    now,
  }).state;
  assert.equal(refreshedState.customerName, "Ajith");
  assert.equal(refreshedState.pendingAction, null);
  assert.doesNotMatch(formatTelegramGreetingReply(refreshedState.customerName), /may i know your name/i);
});

test("Indian mobile number replies are never classified as property-search requests", () => {
  for (const phone of [
    "9080464718",
    "+919080464718",
    "+91 90804-64718",
    "0091 90804 64718",
    "09080464718",
  ]) {
    const intent = classifyTelegramMessage(phone);
    assert.equal(intent.intent, "phone_number", phone);
    assert.deepEqual(intent.filters, {}, phone);
    assert.equal(shouldSearchTelegramProperties(intent.intent, intent.filters), false);
  }
  assert.equal(classifyTelegramMessage("12345").intent, "other");
});

test("a location-only query searches without a budget and asks for one", async () => {
  assert.deepEqual(classifyTelegramMessage("Porur location").filters, { location: "Porur" });
  const state = resolveTelegramSearchState({
    message: "Porur",
    storedState: null,
    now,
  });
  assert.deepEqual(state.filters, { location: "Porur" });
  assert.equal(shouldSearchTelegramProperties("property_search", state.filters), true);

  let actualFilters;
  let actualOptions;
  const result = await searchTelegramProperties(state.filters, {
    search: async (filters, options) => {
      actualFilters = filters;
      actualOptions = options;
      return {
        properties: [{
          id: "property-1",
          property_code: "CHN-001",
          name: "Porur Residence",
          property_type: "Apartment",
          location: "Porur",
          city: "Chennai",
          price: 8_000_000,
          bhk: 2,
          is_demo: true,
        }],
        total: 1,
      };
    },
  });
  assert.equal(Object.hasOwn(actualFilters, "max_budget"), false);
  assert.equal(actualFilters.city, "Chennai");
  assert.deepEqual(actualOptions, { activeOnly: true, excludeDemo: false });
  assert.match(result.reply, /What budget should I use/);
  assert.match(result.reply, /Porur Residence \[DEMO\].*₹80 lakh.*2 BHK.*Apartment.*CHN-001/);
});

test("generic browse requests have no location filter and search all available Chennai properties", () => {
  for (const text of ["anything", "any", "whatever", "suggest", "surprise me", "show me something", "Could you suggest anything"]) {
    const intent = classifyTelegramMessage(text);
    assert.equal(intent.intent, "property_search", text);
    assert.deepEqual(intent.filters, {}, text);
    assert.equal(intent.browseAll, true, text);
    assert.equal(shouldSearchTelegramProperties(intent.intent, intent.filters, intent.browseAll), true, text);
  }
});

test("Pune is recognized as outside Chennai coverage and areas come from the database", async () => {
  const database = {
    async query(statement) {
      if (statement.includes("SELECT DISTINCT city")) {
        return { rows: [{ city: "Chennai" }, { city: "Pune" }, { city: "Hyderabad" }] };
      }
      if (statement.includes("SELECT DISTINCT location")) {
        return { rows: [{ location: "Anna Nagar" }, { location: "Porur" }] };
      }
      throw new Error("Unexpected locality lookup.");
    },
  };
  assert.equal(await getUnsupportedListedCity("Pune", { database }), "Pune");
  assert.equal(await getUnsupportedListedCity("Hyderabad", { database }), "Hyderabad");
  const localities = await getAvailableChennaiLocalities({ database });
  assert.deepEqual(localities, ["Anna Nagar", "Porur"]);
  assert.match(
    formatTelegramUnsupportedCityReply("Pune", localities),
    /currently list properties in Chennai, not Pune.*Anna Nagar, Porur/,
  );
});

test("2BHK under 80 lakh is a cross-locality property search, not a location prompt", () => {
  const intent = classifyTelegramMessage("2BHK under 80 lakh");
  assert.deepEqual(intent.filters, { budget: 8_000_000, bedrooms: 2 });
  assert.equal(shouldSearchTelegramProperties(intent.intent, intent.filters), true);
});

test("3BHK in Porur under 1.5 crore produces only the supplied filters", () => {
  const intent = classifyTelegramMessage("3BHK in Porur under 1.5 crore");
  assert.equal(intent.intent, "property_search");
  assert.deepEqual(intent.filters, {
    location: "Porur",
    budget: 15_000_000,
    bedrooms: 3,
  });
});

test("a new locality replaces the previous search filters", () => {
  const previous = resolveTelegramSearchState({
    message: "Porur",
    now,
  });
  const next = resolveTelegramSearchState({
    message: "show me something in Anna Nagar",
    storedState: previous.state,
    now: new Date(now.getTime() + 60_000),
  });
  assert.deepEqual(next.filters, { location: "Anna Nagar" });
  assert.equal(next.reset, true);
});

test("/start clears filters, and a later budget-only message asks for location", () => {
  const start = resolveTelegramSearchState({
    message: "/start",
    command: { name: "/start", arguments: "" },
    storedState: {
      filters: { location: "Porur", budget: 20_000_000 },
      pendingAction: "booking_lookup_verify",
      bookingDraft: { propertyId: "stale-property" },
      selectedPropertyId: "stale-property",
      lastProperties: [{ id: "stale-property" }],
      updated_at: now.toISOString(),
    },
    now,
  });
  assert.deepEqual(start.filters, {});
  assert.equal(start.state.pendingAction, null);
  assert.equal(start.state.bookingDraft, null);
  assert.equal(start.state.selectedPropertyId, null);
  assert.deepEqual(start.state.lastProperties, []);

  const budgetOnly = resolveTelegramSearchState({
    message: "2 crore",
    storedState: start.state,
    now: new Date(now.getTime() + 60_000),
  });
  assert.deepEqual(budgetOnly.filters, { budget: 20_000_000 });
  assert.equal(shouldSearchTelegramProperties("property_search", budgetOnly.filters), false);
  assert.equal(formatTelegramPromptReply("property_search", budgetOnly.filters), "What area or locality should I search in?");
});

test("Indian budget formats normalize to rupees and no-result replies name applied filters", () => {
  assert.equal(formatTelegramPrice(9_800_000), "₹98 lakh");
  assert.equal(formatTelegramPrice(14_200_000), "₹1.42 crore");
  assert.equal(extractTelegramFilters("under 1.5 cr").budget, 15_000_000);
  assert.equal(extractTelegramFilters("80 lakh").budget, 8_000_000);
  assert.equal(extractTelegramFilters("80L").budget, 8_000_000);
  assert.match(
    formatTelegramInventoryReply([], { location: "Porur", budget: 15_000_000 }),
    /location: Porur, budget: ₹1,50,00,000/,
  );
});

test("no-match searches offer queried Chennai localities with available listings", async () => {
  const result = await searchTelegramProperties({ location: "Porur" }, {
    search: async () => ({ properties: [], total: 0 }),
    getLocalities: async () => ["Anna Nagar", "Porur", "Velachery"],
  });
  assert.match(result.reply, /Other Chennai areas with available listings: Anna Nagar, Velachery/);
});

test("short replies cannot become locations, and a pending budget keeps the last valid locality", () => {
  for (const text of ["Option 1", "Ok anything", "anything", "any", "yes", "no", "first one", "1"]) {
    assert.equal(extractTelegramFilters(text).location, undefined, text);
  }
  const porur = resolveTelegramSearchState({ message: "Porur", now });
  const budget = resolveTelegramSearchState({
    message: "2crore",
    storedState: { ...porur.state, lastQuestion: "budget" },
    now: new Date(now.getTime() + 60_000),
  });
  assert.deepEqual(budget.filters, { location: "Porur", budget: 20_000_000 });

  const annaNagar = resolveTelegramSearchState({
    message: "Anna Nagar",
    storedState: budget.state,
    now: new Date(now.getTime() + 120_000),
  });
  assert.deepEqual(annaNagar.filters, { location: "Anna Nagar" });
});

test("generic reply preserves locality unless it answers the pending filter question", () => {
  const state = {
    filters: { location: "Porur" },
    lastGoodFilters: { location: "Porur" },
    lastQuestion: "next_step",
    updated_at: now.toISOString(),
  };
  const anything = resolveTelegramSearchState({
    message: "Ok anything",
    browseAll: true,
    storedState: state,
    now: new Date(now.getTime() + 60_000),
  });
  assert.deepEqual(anything.filters, { location: "Porur" });

  const anyBudget = resolveTelegramSearchState({
    message: "any budget",
    storedState: { ...state, filters: { location: "Porur", budget: 20_000_000 }, lastQuestion: "next_step" },
    now: new Date(now.getTime() + 60_000),
  });
  assert.deepEqual(anyBudget.filters, { location: "Porur" });
});

test("location validation uses cached database values and rejects unknown locations", async () => {
  let queries = 0;
  const database = {
    async query(statement) {
      queries += 1;
      assert.match(statement, /SELECT DISTINCT BTRIM\(location\)/);
      return { rows: [{ value: "Porur" }, { value: "Anna Nagar" }, { value: "Chennai" }] };
    },
  };
  assert.equal(await matchTelegramLocation("  porur ", { database, now: 1_000 }), "Porur");
  assert.equal(await matchTelegramLocation("Ann Nagar", { database, now: 1_001 }), "Anna Nagar");
  assert.equal(await matchTelegramLocation("xyz", { database, now: 1_002 }), null);
  assert.equal(await matchTelegramLocation("Option 1", { database, now: 1_003 }), null);
  assert.equal(queries, 1);
  assert.match(formatTelegramInvalidLocationReply("xyz", ["Anna Nagar", "Porur"]), /filters are unchanged/);
});

test("numbered references resolve in order and detail replies include property facts", () => {
  const properties = [{ id: "uuid-1" }, { id: "uuid-2" }];
  for (const message of ["Option 1", "first one", "1"]) {
    assert.deepEqual(parseTelegramPropertyReference(message, properties), { index: 1, propertyId: "uuid-1" });
  }
  assert.deepEqual(parseTelegramPropertyReference("the second", properties), { index: 2, propertyId: "uuid-2" });
  assert.deepEqual(parseTelegramPropertyReference("Option 1", []), { index: 1, propertyId: null });
  const details = formatTelegramPropertyDetails({
    id: "uuid-1",
    name: "Porur Home",
    is_demo: true,
    location: "Porur",
    city: "Chennai",
    price: 20_000_000,
    square_feet: 1200,
    bedrooms: 3,
    property_type: "Apartment",
    amenities: ["Lift", "Parking"],
    availability: "Available",
  });
  assert.match(details, /^Porur Home \[DEMO\]/);
  assert.match(details, /Price: ₹2 crore/);
  assert.match(details, /Size: 1,200 sq ft/);
  assert.match(details, /Bedrooms: 3 BHK/);
  assert.match(details, /Amenities: Lift, Parking/);
  assert.match(details, /schedule a site visit/i);
});

test("reset commands clear filters and list references", () => {
  assert.equal(isTelegramResetMessage("reset"), true);
  assert.equal(isTelegramResetMessage("start over"), true);
  const reset = resolveTelegramSearchState({
    message: "reset",
    reset: true,
    storedState: {
      filters: { location: "Porur", budget: 20_000_000 },
      lastGoodFilters: { location: "Porur" },
      lastProperties: [{ id: "uuid-1" }],
      lastQuestion: "next_step",
      updated_at: now.toISOString(),
    },
    now: new Date(now.getTime() + 60_000),
  });
  assert.deepEqual(reset.filters, {});
  assert.deepEqual(reset.state.lastProperties, []);
  assert.equal(reset.state.lastQuestion, null);
});
