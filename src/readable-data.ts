export type ReadableValue =
  | { type: "text"; text: string; muted?: boolean }
  | { type: "object"; fields: { key: string; label: string; value: ReadableValue }[] }
  | { type: "array"; items: ReadableValue[] }
  | { type: "mixed"; items: ReadableValue[] };

const fieldLabels: Record<string, string> = {
  amount: "Amount",
  bedrooms: "Bedrooms",
  customer_name: "Customer Name",
  customer_type: "Customer Type",
  lead_status: "Lead Status",
  lead_source: "Lead Source",
  location: "Location",
  name: "Customer Name",
  phone: "Phone",
  preferred_location: "Preferred Location",
  property_type: "Property Type",
  site_visit_date: "Site Visit Date",
  source: "Lead Source",
  status: "Lead Status",
  transaction_type: "Transaction Type",
};

const currencyField = /(?:amount|budget|price|cost|payment|deposit|revenue|income|emi|value)$/i;
const dateField = /(?:date|time|created_at|updated_at|occurred_at|expires_on)$/i;

export function parseJsonSafely(value: unknown): { value: unknown; malformed: boolean } {
  if (typeof value !== "string") return { value, malformed: false };
  const text = value.trim();
  if (!text) return { value: "", malformed: false };

  try {
    return { value: JSON.parse(text), malformed: false };
  } catch {
    return { value: text, malformed: /^(?:\{|\[)/.test(text) };
  }
}

export function formatFieldLabel(field: string): string {
  const normalized = field.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/[\s-]+/g, "_").toLowerCase();
  if (fieldLabels[normalized]) return fieldLabels[normalized];
  return normalized.split("_").filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join(" ");
}

function isEmpty(value: unknown): boolean {
  return value === null || value === undefined || value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);
}

function formatCurrency(value: string | number): string {
  if (typeof value === "number") {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency: "INR",
      maximumFractionDigits: 2,
    }).format(value);
  }
  if (/^(?:₹|INR\b)/i.test(value)) return value;
  if (/^\s*[\d,.]+\s*(?:lakh|lakhs|crore|crores|cr)\b/i.test(value)) return `₹${value.trim()}`;
  const numeric = Number(value.replace(/[,\s]/g, ""));
  return Number.isFinite(numeric) && value.trim() !== "" ? formatCurrency(numeric) : value;
}

function formatDate(value: string): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(dateOnly ? `${value}T12:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    ...(dateOnly ? {} : { timeStyle: "short" }),
    timeZone: "Asia/Kolkata",
  }).format(date);
}

function findClosingBracket(text: string, start: number): number {
  const stack: string[] = [];
  let quoted = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '"') quoted = true;
    else if (character === "{" || character === "[") stack.push(character);
    else if (character === "}" || character === "]") {
      const opening = stack.pop();
      if ((character === "}" && opening !== "{") || (character === "]" && opening !== "[")) return -1;
      if (!stack.length) return index;
    }
  }
  return -1;
}

function embeddedStructuredData(text: string, emptyText: string): ReadableValue | null {
  const items: ReadableValue[] = [];
  let cursor = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "{" && text[index] !== "[") continue;
    const end = findClosingBracket(text, index);
    if (end < 0) {
      const remainder = text.slice(index);
      if (/^\{\s*"[^"]+"\s*:/.test(remainder) || /^\[\s*(?:\{|"|[-\d]|true\b|false\b|null\b)/.test(remainder)) {
        if (index > cursor) items.push({ type: "text", text: text.slice(cursor, index) });
        items.push({ type: "text", text: "Structured details are unavailable.", muted: true });
        cursor = text.length;
        break;
      }
      continue;
    }
    const fragment = text.slice(index, end + 1);
    let parsed: unknown;
    try {
      parsed = JSON.parse(fragment);
    } catch {
      if (/^\{\s*"[^"]+"\s*:/.test(fragment) || /^\[\s*(?:\{|"|[-\d]|true\b|false\b|null\b)/.test(fragment)) {
        if (index > cursor) items.push({ type: "text", text: text.slice(cursor, index) });
        items.push({ type: "text", text: "Structured details are unavailable.", muted: true });
        cursor = end + 1;
        index = end;
      }
      continue;
    }
    if (index > cursor) items.push({ type: "text", text: text.slice(cursor, index) });
    items.push(formatJsonForDisplay(parsed, "", emptyText));
    cursor = end + 1;
    index = end;
  }
  if (!items.length) return null;
  if (cursor < text.length) items.push({ type: "text", text: text.slice(cursor) });
  return { type: "mixed", items };
}

export function formatJsonForDisplay(value: unknown, field = "", emptyText = "Not provided"): ReadableValue {
  const parsed = parseJsonSafely(value);
  if (parsed.malformed) return { type: "text", text: "Structured details are unavailable.", muted: true };
  const current = parsed.value;
  if (isEmpty(current)) return { type: "text", text: emptyText, muted: true };

  if (typeof current === "string") {
    const embedded = embeddedStructuredData(current, emptyText);
    if (embedded) return embedded;
    if (dateField.test(field)) return { type: "text", text: formatDate(current) };
    if (currencyField.test(field)) return { type: "text", text: formatCurrency(current) };
    return { type: "text", text: current };
  }
  if (typeof current === "number") {
    return {
      type: "text",
      text: currencyField.test(field)
        ? formatCurrency(current)
        : new Intl.NumberFormat("en-IN").format(current),
    };
  }
  if (typeof current === "boolean") return { type: "text", text: current ? "Yes" : "No" };

  if (Array.isArray(current)) {
    return {
      type: "array",
      items: current.map((item) => formatJsonForDisplay(item, field, emptyText)),
    };
  }

  if (typeof current === "object") {
    const fields = Object.entries(current as Record<string, unknown>)
      .filter(([, child]) => !isEmpty(child))
      .map(([key, child]) => ({
        key,
        label: formatFieldLabel(key),
        value: formatJsonForDisplay(child, key, emptyText),
      }));
    return fields.length
      ? { type: "object", fields }
      : { type: "text", text: emptyText, muted: true };
  }

  return { type: "text", text: String(current) };
}

export function isStructuredDetailsUnavailable(value: unknown): boolean {
  const formatted = formatJsonForDisplay(value);
  return formatted.type === "text" && formatted.text === "Structured details are unavailable.";
}
