import { pool } from "../db/pool.js";
import { HttpError } from "../errors.js";
import { listProperties } from "./propertyService.js";

const greetingPattern = /^(?:hi|hello|hey)(?:\s+there)?[!,. ]*$|^(?:good morning|good afternoon|good evening)[!,. ]*$/i;
const searchPattern = /\b(?:property|properties|home|homes|house|houses|flat|flats|apartment|apartments|villa|villas|plot|plots|bhk|show|find|search|available|under|below|budget|bedrooms?)\b/i;
const generalQuestionPattern = /^(?:can|could|do|does|did|is|are|what|when|where|why|who|how|tell me|explain)\b/i;
const browseRequestPattern = /\b(?:anything|any|whatever|suggest|surprise me)\b|show me something|show (?:me )?(?:all )?properties|browse properties|list properties|available properties/i;
const resetPattern = /^(?:\/reset|reset|start over)[!,. ]*$/i;
const indianMobilePattern = /^(?:\+?91[\s().-]*|0091[\s().-]*|0)?[6-9](?:[\s().-]*\d){9}$/;
const moneyPattern = /(?:₹|rs\.?\s*)?(\d[\d,]*(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|lakh|lac|l|c|million|m)?/i;
const contextualMoneyPattern = /(?:\bbudget\s*(?:is|of|:)?|\bunder\b|\bbelow\b|\bless than\b|\bup to\b|\bmaximum\b|\bmax\b|₹|\brs\.?)\s*(\d[\d,]*(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|lakh|lac|l|c|million|m)?/i;
const locationStopWords = new Set([
  "a", "about", "all", "an", "and", "any", "anything", "apartment",
  "apartments", "available", "below", "bedroom", "bedrooms", "bhk", "browse",
  "budget", "buy", "can", "cheaper", "could", "do", "does", "find", "first",
  "flat", "flats", "for", "fourth", "help", "hello", "hey", "hi", "home", "homes", "house", "houses",
  "how", "i", "i'm", "i’m", "im", "am", "in", "is", "it", "less", "list", "location", "looking", "me",
  "more", "my", "near", "next", "no", "of", "ok", "okay", "one", "option",
  "or", "other", "please", "process", "property", "properties", "purchase",
  "second", "search", "sell", "show", "something", "suggest", "sure", "surprise",
  "tell", "thank", "thanks", "that", "the", "third", "this", "to", "under",
  "whatever", "villa", "villas", "want", "what", "when", "where", "which",
  "who", "why", "with", "would", "yes", "yeah", "ya", "aama", "seri",
  "venam", "illa", "no", "you", "your",
]);
const FILTER_KEYS = ["location", "budget", "property_type", "bedrooms"];
const SUPPORTED_CITY = "Chennai";
const LOCATION_CACHE_TTL_MS = 5 * 60 * 1000;
let locationCache = { database: null, expiresAt: 0, values: [] };

function parseBudget(text, hasCommandBudgetContext = false) {
  const match = contextualMoneyPattern.exec(text) || moneyPattern.exec(text);
  if (!match) return null;
  const number = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(number) || number <= 0) return null;
  const unit = (match[2] || "").toLowerCase();
  const hasBudgetContext = hasCommandBudgetContext
    || /₹|\brs\.?|\bbudget\b|\bunder\b|\bbelow\b|\bless than\b|\bup to\b|\bmaximum\b|\bmax\b/i.test(text);
  if (!unit && !hasBudgetContext) return null;
  const multiplier = /^(?:crore|crores|cr|c)$/.test(unit)
    ? 10_000_000
    : /^(?:lakh|lakhs|lac|lacs|l)$/.test(unit)
      ? 100_000
      : /^(?:million|m)$/.test(unit)
        ? 1_000_000
        : 1;
  const budget = Math.round(number * multiplier);
  return Number.isSafeInteger(budget) ? budget : null;
}

function parseBedrooms(text) {
  const match = /\b([1-9])\s*(?:bhk|bed(?:room)?s?)\b/i.exec(text);
  return match ? Number(match[1]) : null;
}

function parsePropertyType(text) {
  const match = /\b(apartments?|flats?|villas?|plots?|houses?|commercial)\b/i.exec(text);
  if (!match) return null;
  const value = match[1].toLowerCase();
  if (value.startsWith("flat")) return "Apartment";
  if (value.startsWith("house")) return "Independent House";
  if (value.endsWith("s")) return value.slice(0, -1);
  return value[0].toUpperCase() + value.slice(1);
}

function parseLocation(text) {
  const explicit = /\b(?:in|at|near|around|location(?:\s+is)?|prefer(?:red)?(?:\s+location)?)\s+([a-z][a-z -]*?)(?=\s+(?:under|below|less than|up to|within|with|for|and|budget)\b|[,;.!?]|$)/i.exec(text);
  if (explicit) {
    const location = explicit[1].trim().replace(/\s+/g, " ");
    return location || null;
  }

  const candidates = text
    .replace(/\b[1-9]\s*(?:bhk|bed(?:room)?s?)\b/ig, " ")
    .replace(new RegExp(moneyPattern.source, "gi"), " ")
    .replace(/[₹,.;!?]/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word && !locationStopWords.has(word) && !/^\d+$/.test(word));
  if (!candidates.length || candidates.length > 4) return null;
  return candidates.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
}

export function parseTelegramGreetingName(message) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!text || text.startsWith("/")) return null;
  const namePrefix = /^(?:my\s+name\s+is|this\s+is|i\s+am|i['’]m|en\s+peru)\s+(.+)$/i;
  const prefixed = namePrefix.exec(text);
  const candidate = (prefixed ? prefixed[1] : text)
    .replace(/[.!?]+$/, "")
    .trim()
    .replace(/\s+/g, " ");
  if (
    !candidate
    || candidate.length > 100
    || !/^[A-Za-z][A-Za-z.'’-]*(?:\s+[A-Za-z][A-Za-z.'’-]*){0,3}$/.test(candidate)
  ) return null;
  const parts = candidate.split(" ");
  const nonNameWords = new Set([
    "a", "am", "an", "and", "apartment", "are", "buy", "buying", "flat", "for",
    "hello", "hey", "hi", "home", "house", "i", "is", "know", "looking", "may",
    "my", "name", "near", "no", "property", "rent", "renting", "sell", "selling",
    "searching", "this", "to", "villa", "want", "yes", "you",
  ]);
  if (parts.some((part) => nonNameWords.has(part.toLowerCase()))) return null;
  return parts
    .map((part) => `${part[0].toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join(" ");
}

export function shouldInterruptTelegramGreetingName(message, {
  parsedCommand = null,
  intent = null,
  reset = false,
  globalIntent = null,
} = {}) {
  if (parsedCommand) return true;
  if (parseTelegramGreetingName(message)) return false;
  return intent === "property_search" || reset || Boolean(globalIntent);
}

export function extractTelegramFilters(message, command = null) {
  const original = typeof message === "string" ? message.trim() : "";
  const text = command ? command.arguments?.trim() || "" : original;
  const commandName = command?.name || null;
  const budget = parseBudget(text, commandName === "/budget");
  const bedrooms = parseBedrooms(text);
  const propertyType = parsePropertyType(text);
  let location = null;
  if (commandName === "/location") {
    location = text || null;
  } else if (commandName === "/properties" && !text) {
    location = null;
  } else {
    location = parseLocation(text);
  }

  return {
    ...(location ? { location } : {}),
    ...(budget !== null ? { budget } : {}),
    ...(propertyType ? { property_type: propertyType } : {}),
    ...(bedrooms !== null ? { bedrooms } : {}),
  };
}

export function classifyTelegramMessage(message, command = null) {
  const text = typeof message === "string" ? message.trim() : "";
  if (!command && indianMobilePattern.test(text)) {
    return { intent: "phone_number", filters: {} };
  }
  const filters = extractTelegramFilters(text, command);
  const commandText = command ? command.arguments || "" : text;
  const browseAll = Object.keys(filters).length === 0
    && browseRequestPattern.test(commandText.trim());
  if (!command && resetPattern.test(text)) {
    return { intent: "command", filters: {}, reset: true };
  }
  if (command && ["/properties", "/search", "/location", "/budget"].includes(command.name)) {
    return {
      intent: "property_search",
      filters,
      browseAll: browseAll || (command.name === "/properties" && !command.arguments),
    };
  }
  if (command) return { intent: "command", filters };
  if (greetingPattern.test(text)) return { intent: "greeting", filters: {} };
  if (browseAll) return { intent: "property_search", filters, browseAll: true };
  if (generalQuestionPattern.test(text) && !searchPattern.test(text) && !/\b(?:in|at|near|around)\b/i.test(text)) {
    return { intent: "other", filters: {} };
  }
  if (
    searchPattern.test(text)
    || Object.keys(filters).length > 0
  ) {
    return { intent: "property_search", filters };
  }
  return { intent: "other", filters: {} };
}

function isNewSearch(text, command, extracted, browseAll) {
  const name = command?.name;
  if (["/start", "/properties", "/property", "/search", "/location"].includes(name)) return true;
  if (browseAll && command) return true;
  if (/\b(?:show|find|search|looking for|want to see|browse|list)\b/i.test(text)) return true;
  if (extracted.location && /\b(?:in|at|near|around)\b/i.test(text)) return true;
  if (extracted.bedrooms !== undefined && extracted.budget !== undefined) return true;
  if (/^(?:properties|property|show properties|browse properties)$/i.test(text.trim())) return true;
  return Boolean(extracted.location && extracted.budget === undefined
    && extracted.property_type === undefined && extracted.bedrooms === undefined);
}

export function getTelegramFilterToClear(message, lastQuestion = null) {
  const text = typeof message === "string" ? message.trim().toLowerCase() : "";
  if (/\b(?:any|no|whatever)\s+(?:budget|price)\b/.test(text)) return "budget";
  if (/\b(?:any|no|whatever)\s+(?:area|location)\b/.test(text)) return "location";
  if (/\b(?:any|no|whatever)\s+(?:property\s+)?type\b/.test(text)) return "property_type";
  if (/\b(?:any|no|whatever)\s+(?:bedrooms?|bhk|rooms?)\b/.test(text)) return "bedrooms";
  if (/^(?:(?:ok|okay|sure|yes|please)\s+)?(?:anything|any|whatever|surprise me)[!. ]*$/i.test(text)
    && FILTER_KEYS.includes(lastQuestion)) {
    return lastQuestion;
  }
  return null;
}

export function resolveTelegramSearchState({
  message,
  command = null,
  browseAll = false,
  reset = false,
  extractedFilters = null,
  storedState = null,
  now = new Date(),
}) {
  const extracted = reset
    ? {}
    : extractedFilters || extractTelegramFilters(message, command);
  const timestamp = storedState?.updated_at ? Date.parse(storedState.updated_at) : NaN;
  const expired = !Number.isFinite(timestamp) || now.getTime() - timestamp >= 30 * 60 * 1000;
  const shouldReset = reset || expired || isNewSearch(message, command, extracted, browseAll);
  const previous = !shouldReset && storedState?.filters && typeof storedState.filters === "object"
    ? storedState.filters
    : {};
  const filters = {};
  for (const key of FILTER_KEYS) {
    const value = Object.hasOwn(extracted, key) ? extracted[key] : previous[key];
    if (value !== undefined && value !== null && value !== "") filters[key] = value;
  }
  const clearFilter = getTelegramFilterToClear(message, storedState?.lastQuestion);
  if (clearFilter) delete filters[clearFilter];
  const lastGoodFilters = shouldReset
    ? {}
    : storedState?.lastGoodFilters && typeof storedState.lastGoodFilters === "object"
      ? { ...storedState.lastGoodFilters }
      : { ...previous };
  return {
    filters,
    extracted,
    expired,
    reset: shouldReset,
    clearFilter,
    state: {
      ...(!shouldReset && storedState && typeof storedState === "object" ? storedState : {}),
      filters,
      lastGoodFilters,
      lastProperties: shouldReset || !Array.isArray(storedState?.lastProperties)
        ? []
        : storedState.lastProperties,
      lastQuestion: shouldReset ? null : storedState?.lastQuestion || null,
      pendingAction: shouldReset ? null : storedState?.pendingAction || null,
      selectedPropertyId: shouldReset ? null : storedState?.selectedPropertyId || null,
      bookingDraft: shouldReset ? null : storedState?.bookingDraft || null,
      updated_at: now.toISOString(),
    },
  };
}

function normalizeLocation(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

async function getPropertyLocationValues(database, now) {
  if (locationCache.database === database && locationCache.expiresAt > now) {
    return locationCache.values;
  }
  const result = await database.query(
    `SELECT value FROM (
       SELECT DISTINCT BTRIM(location) AS value
       FROM properties
       WHERE archived_at IS NULL AND NULLIF(BTRIM(location), '') IS NOT NULL
       UNION
       SELECT DISTINCT BTRIM(city) AS value
       FROM properties
       WHERE archived_at IS NULL AND NULLIF(BTRIM(city), '') IS NOT NULL
     ) property_locations
     ORDER BY value`,
  );
  const values = result.rows.map((row) => String(row.value));
  locationCache = { database, expiresAt: now + LOCATION_CACHE_TTL_MS, values };
  return values;
}

function levenshteinDistance(left, right) {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = previous[0];
    previous[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const above = previous[rightIndex];
      previous[rightIndex] = Math.min(
        previous[rightIndex] + 1,
        previous[rightIndex - 1] + 1,
        diagonal + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return previous[right.length];
}

export async function matchTelegramLocation(value, {
  database = pool,
  now = Date.now(),
} = {}) {
  const normalized = normalizeLocation(value);
  if (!normalized || normalized.split(" ").every((word) => locationStopWords.has(word) || /^\d+$/.test(word))) {
    return null;
  }
  const locations = await getPropertyLocationValues(database, now);
  const exact = locations.find((location) => normalizeLocation(location) === normalized);
  if (exact) return exact;

  const maximumLength = normalized.length;
  const maxDistance = maximumLength <= 6 ? 1 : maximumLength <= 11 ? 2 : 3;
  const matches = locations
    .map((location) => ({
      location,
      distance: levenshteinDistance(normalized, normalizeLocation(location)),
    }))
    .filter(({ distance }) => distance <= maxDistance && distance / maximumLength <= 0.2)
    .sort((left, right) => left.distance - right.distance);
  if (!matches.length || (matches[1] && matches[1].distance === matches[0].distance)) return null;
  return matches[0].location;
}

export function isTelegramResetMessage(message) {
  return typeof message === "string" && resetPattern.test(message.trim());
}

export function parseTelegramPropertyReference(message, lastProperties = []) {
  const text = typeof message === "string" ? message.trim().toLowerCase() : "";
  const ordinalIndexes = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };
  const optionMatch = /^option\s*([1-5])(?:\b.*)?$/i.exec(text);
  const numberMatch = /^([1-5])$/.exec(text);
  const ordinalMatch = /^(?:the\s+)?(first|second|third|fourth|fifth)(?:\s+one)?$/.exec(text);
  const index = optionMatch
    ? Number(optionMatch[1])
    : numberMatch
      ? Number(numberMatch[1])
      : ordinalMatch
        ? ordinalIndexes[ordinalMatch[1]]
        : null;
  if (!index) return null;
  const entry = lastProperties[index - 1];
  return {
    index,
    propertyId: typeof entry === "string" ? entry : entry?.id || null,
  };
}

export function formatTelegramPropertyDetails(property) {
  const location = [property.location, property.city].filter(Boolean).join(", ") || "Location not listed";
  const bedrooms = property.bedrooms ?? property.bhk;
  const size = property.square_feet
    ? `${Number(property.square_feet).toLocaleString("en-IN")} sq ft`
    : "Not listed";
  const amenities = Array.isArray(property.amenities) && property.amenities.length
    ? property.amenities.join(", ")
    : "Not listed";
  const propertyId = property.property_code || property.id?.slice(0, 8) || "Not listed";
  const title = property.name || "Property";
  return [
    `${title}${property.is_demo && !/\[DEMO\]/i.test(title) ? " [DEMO]" : ""} | ID: ${propertyId}`,
    `Location: ${location}`,
    `Price: ${formatTelegramPrice(property.price)}`,
    `Size: ${size}`,
    `Bedrooms: ${bedrooms ? `${bedrooms} BHK` : "Not listed"}`,
    `Type: ${property.property_type || "Not listed"}`,
    `Amenities: ${amenities}`,
    `Status: ${property.availability || "Not listed"}`,
    "Would you like to schedule a site visit?",
  ].join("\n");
}

export function formatTelegramInvalidLocationReply(value, localities) {
  const areas = localities.length
    ? `Known Chennai areas include: ${localities.join(", ")}.`
    : "There are no currently available Chennai areas to suggest.";
  return `I couldn't find "${value}" as a Chennai area. ${areas} Your current filters are unchanged.`;
}

export function shouldSearchTelegramProperties(intent, filters, browseAll = false) {
  return intent === "property_search"
    && (browseAll || Boolean(filters.location || filters.property_type || filters.bedrooms));
}

export function formatTelegramPromptReply(intent, filters = {}) {
  if (intent === "greeting") {
    return "Hi! Welcome to HAVEN Real Estate. How can I help you today? May I know your name, please?";
  }
  if (intent === "other") {
    return "I can help you find available properties in Chennai. Tell me the area, your budget, and the property type or number of bedrooms you're looking for.";
  }
  if (intent === "property_search" && !filters.location) {
    return filters.budget
      ? "What area or locality should I search in?"
      : "Which area or locality should I search in? You can also include a budget and property type.";
  }
  return null;
}

export function formatTelegramGreetingReply(customerName = null) {
  return customerName
    ? "Hi! Welcome to HAVEN Real Estate. How can I help you today?"
    : formatTelegramPromptReply("greeting");
}

export async function getTelegramSearchState(chatId, { database = pool } = {}) {
  const result = await database.query(
    `SELECT lead.requirements
     FROM lead_identities identity
     JOIN leads lead ON lead.id = identity.lead_id
     WHERE identity.channel = 'telegram' AND identity.external_id = $1
     LIMIT 1`,
    [String(chatId)],
  );
  const requirements = result.rows[0]?.requirements;
  return requirements && typeof requirements === "object" ? requirements : null;
}

export async function getAvailableChennaiLocalities({ database = pool } = {}) {
  const result = await database.query(
    `SELECT DISTINCT location
     FROM properties
     WHERE archived_at IS NULL
       AND availability = 'Available'
       AND city ILIKE $1
       AND NULLIF(BTRIM(location), '') IS NOT NULL
     ORDER BY location`,
    [`%${SUPPORTED_CITY}%`],
  );
  return result.rows.map((row) => row.location);
}

export async function getUnsupportedListedCity(location, { database = pool } = {}) {
  if (!location) return null;
  const result = await database.query(
    `SELECT DISTINCT city
     FROM properties
     WHERE archived_at IS NULL
       AND availability = 'Available'
       AND city IS NOT NULL`,
  );
  const requested = location.trim().toLocaleLowerCase();
  return result.rows
    .map((row) => String(row.city || "").trim())
    .find((city) => city
      && city.toLocaleLowerCase() !== SUPPORTED_CITY.toLocaleLowerCase()
      && city.toLocaleLowerCase() === requested) || null;
}

export function formatTelegramPrice(price) {
  const amount = Number(price);
  if (!Number.isFinite(amount) || amount <= 0) return "Price not listed";
  if (amount >= 10_000_000) {
    return `₹${(amount / 10_000_000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} crore`;
  }
  if (amount >= 100_000) {
    return `₹${(amount / 100_000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} lakh`;
  }
  return `₹${amount.toLocaleString("en-IN")}`;
}

function formatTelegramBudgetFilter(budget) {
  const amount = Number(budget);
  if (amount >= 10_000_000) {
    return `₹${(amount / 10_000_000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} Cr`;
  }
  return `₹${(amount / 100_000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} lakh`;
}

export function formatTelegramActiveFilters(filters) {
  const active = [
    filters.location || null,
    filters.budget ? `up to ${formatTelegramBudgetFilter(filters.budget)}` : null,
    filters.bedrooms ? `${filters.bedrooms} BHK` : null,
    filters.property_type || null,
  ].filter(Boolean);
  return active.length
    ? `Showing ${active.join(", ")}`
    : "Showing all available Chennai properties";
}

export function formatTelegramUnsupportedCityReply(city, localities) {
  const areas = localities.length
    ? `Available Chennai areas include: ${localities.join(", ")}.`
    : "There are no currently available Chennai areas to suggest.";
  return `We currently list properties in Chennai, not ${city}. ${areas} Which Chennai area would you like to explore?`;
}

export function formatTelegramInventoryReply(properties, filters, alternatives = []) {
  const applied = [
    filters.location ? `location: ${filters.location}` : null,
    filters.budget ? `budget: ₹${Number(filters.budget).toLocaleString("en-IN")}` : null,
    filters.property_type ? `type: ${filters.property_type}` : null,
    filters.bedrooms ? `bedrooms: ${filters.bedrooms}` : null,
  ].filter(Boolean);

  if (!properties.length) {
    const otherAreas = alternatives
      .filter((locality) => locality.toLocaleLowerCase() !== String(filters.location || "").toLocaleLowerCase())
      .slice(0, 10);
    return [
      formatTelegramActiveFilters(filters),
      `No available CRM properties matched${applied.length ? ` the applied filters (${applied.join(", ")})` : " your search"}.`,
      otherAreas.length
        ? `Other Chennai areas with available listings: ${otherAreas.join(", ")}.`
        : "There are no other Chennai areas with available listings right now.",
      "I can also try a higher budget. Which would you prefer?",
    ].join(" ");
  }

  const lines = [
    formatTelegramActiveFilters(filters),
    "Available Chennai properties (demo listings are labeled):",
    ...properties.slice(0, 5).map((property, index) => {
      const location = [property.location, property.city].filter(Boolean).join(", ") || "Location not listed";
      const bedrooms = property.bedrooms ?? property.bhk;
      const propertyReference = property.property_code || property.id?.slice(0, 8) || property.property_id?.slice(0, 8);
      return [
        `${index + 1}. ${property.name || "Property"}${property.is_demo ? " [DEMO]" : ""}`,
        location,
        formatTelegramPrice(property.price),
        bedrooms ? `${bedrooms} BHK` : "Bedrooms not listed",
        property.property_type || "Type not listed",
        propertyReference ? `ID: ${propertyReference}` : null,
      ].filter(Boolean).join(" | ");
    }),
    filters.location && !filters.budget
      ? "What budget should I use to narrow these options?"
      : "Would you like details about one of these properties?",
  ];
  return lines.join("\n");
}

export async function searchTelegramProperties(filters, {
  search = null,
  getLocalities = getAvailableChennaiLocalities,
} = {}) {
  const propertySearch = search || listProperties;
  const where = {
    archived_at: null,
    availability: "Available",
    city_contains: SUPPORTED_CITY,
    ...(filters.location ? {
      location_or_city_or_full_address_contains: filters.location,
      location_match_case_insensitive: true,
    } : {}),
    ...(filters.budget ? { price_lte: filters.budget } : {}),
    ...(filters.property_type ? { property_type_contains: filters.property_type } : {}),
    ...(filters.bedrooms ? { bhk_equals: filters.bedrooms } : {}),
  };
  const queryFilters = {
    city: SUPPORTED_CITY,
    ...(filters.location ? { location: filters.location } : {}),
    ...(filters.budget ? { max_budget: filters.budget } : {}),
    ...(filters.property_type ? { property_type: filters.property_type } : {}),
    ...(filters.bedrooms ? { bhk: filters.bedrooms } : {}),
    page: 1,
    limit: 5,
  };
  console.info("[TELEGRAM] Property search started.", {
    intent: "property_search",
    filters: queryFilters,
    sqlWhereEquivalent: where,
    includeDemoListings: true,
    demoListingsAreLabelled: true,
  });
  let result;
  try {
    result = await propertySearch(queryFilters, { activeOnly: true, excludeDemo: false });
  } catch (error) {
    console.error("[TELEGRAM] Property search failed.", {
      errorCode: error?.code || error?.name || "PROPERTY_SEARCH_FAILED",
    });
    throw new HttpError(503, "The property inventory could not be checked right now.", "PROPERTY_SEARCH_FAILED");
  }
  const properties = result?.properties || [];
  const resultCount = Number.isInteger(result?.total) ? result.total : properties.length;
  console.info("[TELEGRAM] Property search completed.", {
    filters: queryFilters,
    resultCount,
  });
  const alternatives = resultCount === 0 ? await getLocalities() : [];
  return {
    properties: properties.slice(0, 5),
    reply: formatTelegramInventoryReply(properties, filters, alternatives),
    lastQuestion: filters.location && !filters.budget
      ? "budget"
      : "next_step",
  };
}
