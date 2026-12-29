import { FormEvent, Fragment, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { io } from "socket.io-client";
import "./auth.css";
import { CompanyLogo } from "./CompanyLogo";
import { acknowledgeNotification as acknowledgeCrmNotification, addTaskNote, apiRequest, assignNotification, AuthConfiguration, CalendarEventType, CalendarItem, composeEmail, confirmCallbackTime, confirmPasswordReset, connectTelegramBot, ConversationChannel, CrmActivity, CrmConversation, CrmConversationControlEvent, CrmConversationMessage, CrmCustomer, CrmDeal, CrmEmailHistoryItem, CrmEmployee, CrmLead, CrmNotification, CrmProperty, CrmReservation, CrmSiteVisit, CrmTask, CrmTaskNote, CrmUser, DashboardOverview, DealStage, DealSummary, getAuthConfiguration, GmailInboxStatus, ReservationPaymentStatus, ReservationStatus, TaskEmployeeSummary, TaskPriority, TaskStatus, createCalendarEvent, createDeal, createGmailAuthorization, createLeadTelegramLink, createReservation, createReservationTelegramLink, createSiteVisitTelegramLink, createTask, createTelegramEmployeeLinkCode, createTelegramTestSession, deleteDeal, disconnectGmailInbox, disconnectTelegramBot, downloadTelegramAttachment, getAccessToken, getApiOrigin, getCurrentUser, getDashboardOverview, getGmailInboxStatus, getPropertyById, getReportSummary, getTaskEmployeeSummaries, getTaskNotes, getTelegramConfiguration, getTelegramEmployeeLinkStatus, getTelegramTestSession, listActivity, listCalendarEvents, listConversationMessages, listConversations, listCustomers, listDealActivity, listDeals, listEmailHistory, listEmployees, listLeads, listNotifications, listProperties, listReservations, listSiteVisits, listTasks, login, markAllNotificationsRead, markEmailMessageRead, markNotificationRead, markNotificationViewed, registerAccount, registerTelegramWebhook, requestPasswordReset, resendEmailVerification, resendSiteVisitConfirmationEmail, retryCallbackEmail, retryEmailMessage, sendConversationMessage, sendTelegramAttachment, setAccessToken, syncGmailInbox, TelegramConfigurationStatus, TelegramEmployeeLinkCode, TelegramEmployeeLinkStatus, TelegramTestSession, TelegramWebhookStatus, takeOverConversation, takeOverNotification, testTelegramBot, unlinkTelegramEmployeeAccount, updateCalendarEvent, updateConversationControl, updateDeal, updateLead, updateReservation, updateTask, verifyEmailCode, verifyTelegramWebhook } from "./api";
import { ReadableData } from "./ReadableData";
import { isStructuredDetailsUnavailable } from "./readable-data";
import {
  getConversationScrollAction,
  isNearBottom,
  mergeConversationMessages,
  reconcileOptimisticMessage,
} from "./conversationMessages";
import { collectNewNotifications } from "./notificationEvents";
import { NotificationSoundManager } from "./notificationSoundManager";
import { formatDueDate } from "./dateFormatting";
import { isVisitReminderDue, VISIT_REMINDER_WINDOW_MS } from "./calendarReminders";
import {
  createCrmDesktopNotification,
  createVisitDesktopNotification,
  notificationTypeLabel,
  shouldShowDesktopNotification,
} from "./desktopNotifications";

type Page =
  | "Dashboard"
  | "Leads"
  | "Properties"
  | "Deals"
  | "Bookings"
  | "Calendar"
  | "Tasks"
  | "Communication"
  | "Employees"
  | "Activity"
  | "Reports"
  | "Notifications"
  | "Settings";

type IconName =
  | "grid"
  | "users"
  | "building"
  | "deal"
  | "calendar"
  | "check"
  | "chat"
  | "team"
  | "clock"
  | "chart"
  | "bell"
  | "settings"
  | "search"
  | "plus"
  | "filter"
  | "more"
  | "arrow"
  | "menu"
  | "sun"
  | "moon"
  | "mail"
  | "phone"
  | "pin"
  | "download"
  | "eye"
  | "close"
  | "logout"
  | "telegram"
  | "globe";

type DesktopNotificationStatus = "unsupported" | "default" | "denied" | "setup" | "enabled";

function DesktopNotificationControl({
  status,
  error,
  onEnable,
}: {
  status: DesktopNotificationStatus;
  error: string;
  onEnable: () => void;
}) {
  const disabled = status === "enabled" || status === "denied" || status === "unsupported";
  const label = status === "enabled"
    ? "Desktop notifications enabled"
    : status === "denied"
      ? "Desktop notifications blocked"
      : status === "unsupported"
        ? "Desktop notifications unavailable"
        : status === "setup"
          ? "Retry desktop notification setup"
          : "Enable desktop notifications";
  return <div className="desktop-notification-control">
    <Button secondary icon="bell" disabled={disabled} onClick={onEnable}>{label}</Button>
    {status === "denied" && <span className="desktop-notification-note">Allow notifications in your browser’s site settings, then return here.</span>}
    {status === "unsupported" && <span className="desktop-notification-note">This browser does not support desktop notifications.</span>}
    {error && <span className="desktop-notification-error" role="alert">{error}</span>}
  </div>;
}

const icons: Record<IconName, ReactNode> = {
  grid: <><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></>,
  users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></>,
  building: <><path d="M3 21h18M6 21V5l6-3 6 3v16M9 9h.01M15 9h.01M9 13h.01M15 13h.01M9 17h.01M15 17h.01"/></>,
  deal: <><path d="M4 12V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v5M2 12h20v7a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-7Z"/><path d="M9 5V3h6v2M9 15h6"/></>,
  calendar: <><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></>,
  check: <><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></>,
  chat: <><path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"/><path d="M8 9h8M8 13h5"/></>,
  team: <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  chart: <><path d="M4 19V9M10 19V5M16 19v-7M22 19V2M2 19h22"/></>,
  bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.09A1.7 1.7 0 0 0 15.4 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.13.37.35.7.65.95.3.26.68.4 1.08.4H21v4h-.09A1.7 1.7 0 0 0 19.4 15Z"/></>,
  search: <><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></>,
  plus: <><path d="M12 5v14M5 12h14"/></>,
  filter: <><path d="M4 5h16M7 12h10M10 19h4"/></>,
  more: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  arrow: <><path d="m9 18 6-6-6-6"/></>,
  menu: <><path d="M4 7h16M4 12h16M4 17h16"/></>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.66 6.34l1.41-1.41"/></>,
  moon: <path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8Z"/>,
  mail: <><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></>,
  phone: <path d="M22 16.9v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.2 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.69 2.8a2 2 0 0 1-.45 2.11L8.09 9.9a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.33 1.84.56 2.8.69A2 2 0 0 1 22 16.9Z"/>,
  pin: <><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2"/></>,
  download: <><path d="M12 3v12M7 10l5 5 5-5M4 21h16"/></>,
  eye: <><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></>,
  close: <><path d="m6 6 12 12M18 6 6 18"/></>,
  logout: <><path d="M10 17l5-5-5-5M15 12H3"/><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/></>,
  telegram: <><path d="m21 3-7.5 18-3.8-7.1L3 10.1 21 3Z"/><path d="m9.7 13.9 5.2-5"/></>,
  globe: <><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></>,
};

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{icons[name]}</svg>;
}

const nav: { page: Page; icon: IconName }[] = [
  { page: "Dashboard", icon: "grid" }, { page: "Leads", icon: "users" }, { page: "Properties", icon: "building" },
  { page: "Deals", icon: "deal" }, { page: "Bookings", icon: "calendar" }, { page: "Calendar", icon: "calendar" }, { page: "Tasks", icon: "check" },
  { page: "Communication", icon: "chat" }, { page: "Employees", icon: "team" }, { page: "Activity", icon: "clock" },
  { page: "Reports", icon: "chart" }, { page: "Notifications", icon: "bell" }, { page: "Settings", icon: "settings" },
];

function Brand({ compact = false }: { compact?: boolean }) {
  return <div className="brand">
    {compact
      ? <div className="brand-mark brand-symbol-tile"><CompanyLogo variant="symbol" alt="ShinecoreX symbol" /></div>
      : <div className="brand-lockup"><CompanyLogo variant="dark" className="sidebar-company-logo" /><small>REAL ESTATE CRM</small></div>}
  </div>;
}

function Button({ children, icon, secondary = false, onClick, type = "button", disabled = false, className = "" }: { children: ReactNode; icon?: IconName; secondary?: boolean; onClick?: () => void; type?: "button" | "submit"; disabled?: boolean; className?: string }) {
  return <button type={type} className={`btn ${secondary ? "secondary" : ""} ${className}`} onClick={onClick} disabled={disabled}>{icon && <Icon name={icon} size={16} />}{children}</button>;
}

function ConfirmDialog({ title, message, confirmLabel, onCancel, onConfirm }: {
  title: string;
  message: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onCancel();
    } finally {
      setBusy(false);
    }
  };
  return <div className="modal-backdrop property-confirm-backdrop">
    <section className="modal confirmation-modal" role="alertdialog" aria-modal="true" aria-labelledby="confirm-dialog-title">
      <header><div><span className="eyebrow">PLEASE CONFIRM</span><h2 id="confirm-dialog-title">{title}</h2></div><button onClick={onCancel} disabled={busy} aria-label="Close confirmation"><Icon name="close"/></button></header>
      <p>{message}</p>
      <footer><Button secondary disabled={busy} onClick={onCancel}>Keep it</Button><Button className="danger-button" disabled={busy} onClick={() => void confirm()}>{busy ? "Updating..." : confirmLabel}</Button></footer>
    </section>
  </div>;
}

function Badge({ children, tone = "blue" }: { children: ReactNode; tone?: string }) {
  const statusTone = typeof children === "string" ? badgeToneForStatus(children) : null;
  return <span className={`badge ${statusTone || tone}`}><i />{children}</span>;
}

function Avatar({ initials, size = "md", imageUrl }: { initials: string; size?: "sm" | "md" | "lg"; imageUrl?: string | null }) {
  return <span className={`avatar ${size}`}>{imageUrl ? <img src={imageUrl} alt="" /> : <span>{initials}</span>}</span>;
}

function badgeToneForStatus(status: string) {
  const tones: Record<string, string> = {
    available: "green",
    assigned: "blue",
    booked: "violet",
    cancelled: "rose",
    canceled: "rose",
    closed: "rose",
    "closed won": "green",
    completed: "green",
    confirmed: "green",
    contacted: "blue",
    converted: "green",
    expired: "rose",
    failed: "rose",
    handled: "green",
    in_progress: "blue",
    lost: "rose",
    new: "blue",
    overdue: "rose",
    paid: "green",
    "partially paid": "amber",
    pending: "amber",
    "pending assignment": "amber",
    "pending confirmation": "amber",
    "payment pending": "amber",
    "property booked": "violet",
    qualified: "violet",
    read: "blue",
    refunded: "violet",
    reserved: "violet",
    rescheduled: "violet",
    responded: "green",
    resolved: "green",
    sold: "rose",
    "site visit": "violet",
    "site visit completed": "green",
    "site visit scheduled": "violet",
    "to do": "blue",
    unassigned: "amber",
    "in progress": "blue",
  };
  return tones[status.trim().toLowerCase()] || null;
}

function isMissingCustomerName(name: string | null | undefined) {
  const normalized = name?.trim().toLowerCase();
  return !normalized || ["name not provided", "new customer", "customer", "unnamed customer enquiry"].includes(normalized);
}

function customerNameForDisplay(name: string | null | undefined, channel?: string | null) {
  if (!isMissingCustomerName(name)) return name!.trim();
  const normalizedChannel = channel?.trim().toLowerCase() || "";
  if (normalizedChannel.includes("telegram")) return "Telegram user";
  if (normalizedChannel.includes("website") || normalizedChannel.includes("web") || /live[-_ ]?chat/.test(normalizedChannel)) {
    return "Website visitor";
  }
  return "Unknown contact";
}

function customerInitials(name: string | null | undefined, channel?: string | null) {
  return customerNameForDisplay(name, channel)
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function CustomerName({ name, channel }: { name: string | null | undefined; channel?: string | null }) {
  const fallback = isMissingCustomerName(name);
  const normalizedChannel = channel?.trim().toLowerCase() || "";
  const icon: IconName = normalizedChannel.includes("telegram")
    ? "telegram"
    : normalizedChannel.includes("website") || normalizedChannel.includes("web") || /live[-_ ]?chat/.test(normalizedChannel)
      ? "globe"
      : "users";
  const label = customerNameForDisplay(name, channel);
  return fallback ? <span className="customer-display"><Icon name={icon} size={13} />{label}</span> : <>{label}</>;
}

function LoadingSkeleton({ rows = 4 }: { rows?: number }) {
  return <div className="loading-skeleton" role="status" aria-label="Loading">
    {Array.from({ length: rows }, (_, index) => <div className="loading-skeleton-row" key={index}><i /><span /><b /></div>)}
  </div>;
}

function EmptyState({ icon, title, description, actionLabel, onAction }: {
  icon: IconName;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return <div className="empty-state">
    <span className="empty-state-icon"><Icon name={icon} size={20} /></span>
    <div><b>{title}</b><p>{description}</p></div>
    {actionLabel && onAction && <Button secondary onClick={onAction}>{actionLabel}</Button>}
  </div>;
}

type GlobalSearchResult =
  | { kind: "lead"; record: CrmLead }
  | { kind: "property"; record: CrmProperty }
  | { kind: "booking"; record: CrmSiteVisit };

function GlobalSearch({ onOpen }: { onOpen: (result: GlobalSearchResult) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GlobalSearchResult[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(true);
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, []);

  useEffect(() => {
    const term = query.trim();
    if (!term) {
      setResults([]);
      setError("");
      setLoading(false);
      setActiveIndex(0);
      return undefined;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setError("");
      Promise.all([
        listLeads({ q: term, page: 1, limit: 100 }),
        listProperties(term),
        listSiteVisits({ q: term, page: 1, limit: 100 }),
      ]).then(([leadResult, propertyResult, bookingResult]) => {
        if (!active) return;
        const nextResults: GlobalSearchResult[] = [
          ...leadResult.leads.slice(0, 6).map((record) => ({ kind: "lead" as const, record })),
          ...propertyResult.properties.slice(0, 6).map((record) => ({ kind: "property" as const, record })),
          ...bookingResult.site_visits.slice(0, 6).map((record) => ({ kind: "booking" as const, record })),
        ];
        setResults(nextResults);
        setActiveIndex(0);
      }).catch((searchError: unknown) => {
        if (!active) return;
        setResults([]);
        setError(searchError instanceof Error ? searchError.message : "Search is unavailable right now.");
      }).finally(() => {
        if (active) setLoading(false);
      });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, retry]);

  const openResult = (result: GlobalSearchResult) => {
    setOpen(false);
    setQuery("");
    onOpen(result);
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      setQuery("");
      inputRef.current?.blur();
    } else if (event.key === "ArrowDown" && results.length) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === "ArrowUp" && results.length) {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + results.length) % results.length);
    } else if (event.key === "Enter" && results[activeIndex]) {
      event.preventDefault();
      openResult(results[activeIndex]);
    }
  };
  const resultTitle = (result: GlobalSearchResult): ReactNode => result.kind === "lead"
    ? <CustomerName name={result.record.customer_name} channel={result.record.source}/>
    : result.kind === "property"
      ? result.record.name
      : <CustomerName name={result.record.customer_name} channel={result.record.source}/>;
  const resultDetail = (result: GlobalSearchResult) => result.kind === "lead"
    ? [result.record.property_name, result.record.phone || result.record.email].filter(Boolean).join(" · ") || "Lead"
    : result.kind === "property"
      ? [result.record.property_type, result.record.location, result.record.city].filter(Boolean).join(" · ")
      : [result.record.reference, result.record.property_name, result.record.status].filter(Boolean).join(" · ");
  const kindLabel = (kind: GlobalSearchResult["kind"]) => kind === "lead" ? "Leads" : kind === "property" ? "Properties" : "Bookings";
  const groups = (["lead", "property", "booking"] as const).map((kind) => ({
    kind,
    results: results.filter((result) => result.kind === kind),
  })).filter((group) => group.results.length > 0);

  return <div className="global-search-wrap">
    <div className="global-search">
      <Icon name="search" size={16} />
      <input
        ref={inputRef}
        aria-label="Search leads, properties and bookings"
        aria-expanded={open && Boolean(query.trim())}
        aria-controls="global-search-results"
        role="combobox"
        aria-autocomplete="list"
        aria-activedescendant={open && results[activeIndex] ? `global-search-result-${activeIndex}` : undefined}
        placeholder="Search CRM"
        value={query}
        onFocus={() => setOpen(true)}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
        onKeyDown={handleKeyDown}
      />
      {!query && <kbd>Ctrl K</kbd>}
      {open && query.trim() && <div className="global-search-results" id="global-search-results" role="listbox">
        {loading && <div className="global-search-message">Searching CRM…</div>}
        {!loading && error && <div className="global-search-message global-search-error" role="alert">{error}<button type="button" onClick={() => setRetry((value) => value + 1)}>Retry</button></div>}
        {!loading && !error && groups.map((group) => <section className="global-search-group" key={group.kind} aria-label={kindLabel(group.kind)}>
          <h3>{kindLabel(group.kind)}</h3>
          {group.results.map((result) => {
            const index = results.indexOf(result);
            return <button
              type="button"
              id={`global-search-result-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              className={index === activeIndex ? "active" : ""}
              key={`${result.kind}:${result.record.id}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => openResult(result)}
            >
              <span className="global-search-result-icon"><Icon name={result.kind === "lead" ? "users" : result.kind === "property" ? "building" : "calendar"} size={15} /></span>
              <span><b>{resultTitle(result)}</b><small>{resultDetail(result)}</small></span>
              <kbd>↵</kbd>
            </button>;
          })}
        </section>)}
        {!loading && !error && !results.length && <div className="global-search-empty"><Icon name="search" size={18}/><span>No matching leads, properties or bookings.</span><button type="button" onClick={() => setQuery("")}>Clear search</button></div>}
      </div>}
    </div>
  </div>;
}

type AuthScreen = "login" | "signup" | "verify-signup" | "forgot" | "reset";

function readAuthTheme() {
  try {
    return localStorage.getItem("shinecorex.auth.theme") === "dark";
  } catch {
    return false;
  }
}

function passwordStrength(password: string) {
  const checks = [
    password.length >= 12,
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /\d/.test(password),
    /[^a-zA-Z0-9]/.test(password),
  ].filter(Boolean).length;
  const score = password.length < 8 ? 0 : checks <= 2 ? 1 : checks === 3 ? 2 : checks === 4 ? 3 : 4;
  return {
    score,
    label: ["Add a longer password", "Weak", "Fair", "Good", "Strong"][score],
  };
}

function Auth({ onEnter }: { onEnter: (user: CrmUser) => void }) {
  const [screen, setScreen] = useState<AuthScreen>("login");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dark, setDark] = useState(readAuthTheme);
  const [authConfiguration, setAuthConfiguration] = useState<AuthConfiguration | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loginEmail, setLoginEmail] = useState("");
  const [pendingEmail, setPendingEmail] = useState("");
  const [pendingName, setPendingName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  useEffect(() => {
    let active = true;
    getAuthConfiguration()
      .then((configuration) => {
        if (active) setAuthConfiguration(configuration);
      })
      .catch((configurationError) => {
        console.error("Could not load CRM authentication configuration.", configurationError);
        if (active) setAuthConfiguration({
          email_verification_configured: false,
          providers: { google: false, microsoft: false },
        });
      });
    return () => { active = false; };
  }, []);

  const transitionTo = (next: AuthScreen) => {
    setScreen(next);
    setError("");
    setNotice("");
    setShowPassword(false);
    setNewPassword("");
  };

  const toggleTheme = () => {
    setDark((current) => {
      const next = !current;
      try {
        localStorage.setItem("shinecorex.auth.theme", next ? "dark" : "light");
      } catch (themeError) {
        console.error("Could not save the authentication theme preference.", themeError);
      }
      return next;
    });
  };

  const tiltCard = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    event.currentTarget.style.setProperty("--tilt-x", `${-y * 2.2}deg`);
    event.currentTarget.style.setProperty("--tilt-y", `${x * 2.2}deg`);
  };

  const submitLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    const data = new FormData(event.currentTarget);
    try {
      const email = String(data.get("email") || "").trim();
      const rememberMe = data.get("remember_me") === "on";
      setLoginEmail(email);
      onEnter(await login(email, String(data.get("password") || ""), rememberMe));
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  };

  const submitSignup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    const data = new FormData(event.currentTarget);
    const email = String(data.get("email") || "").trim().toLowerCase();
    const password = String(data.get("password") || "");
    const confirmPassword = String(data.get("confirm_password") || "");
    if (password !== confirmPassword) {
      setError("Your passwords do not match.");
      setBusy(false);
      return;
    }
    try {
      const displayName = String(data.get("display_name") || "").trim();
      await registerAccount({
        display_name: displayName,
        email,
        phone: String(data.get("phone") || "").trim(),
        password,
      });
      setPendingEmail(email);
      setPendingName(displayName);
      setScreen("verify-signup");
      setNotice(`Enter the 6-digit code sent to ${email}.`);
    } catch (signupError) {
      setError(signupError instanceof Error ? signupError.message : "Unable to create your account.");
    } finally {
      setBusy(false);
    }
  };

  const submitEmailVerification = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const data = new FormData(event.currentTarget);
    try {
      onEnter(await verifyEmailCode(pendingEmail, String(data.get("code") || "")));
    } catch (verificationError) {
      setError(verificationError instanceof Error ? verificationError.message : "The code could not be verified.");
    } finally {
      setBusy(false);
    }
  };

  const resendVerification = async () => {
    const email = pendingEmail || loginEmail.trim().toLowerCase();
    if (!email) {
      setError("Enter your work email first.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await resendEmailVerification(email);
      setPendingEmail(email);
      setScreen("verify-signup");
      setNotice(`If ${email} needs verification, a new code has been sent.`);
    } catch (resendError) {
      setError(resendError instanceof Error ? resendError.message : "Unable to send a new code.");
    } finally {
      setBusy(false);
    }
  };

  const submitForgotPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    const email = String(new FormData(event.currentTarget).get("email") || "").trim().toLowerCase();
    try {
      await requestPasswordReset(email);
      setPendingEmail(email);
      setScreen("reset");
      setNotice("If an active account uses this email, a reset code has been sent.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to request a reset code.");
    } finally {
      setBusy(false);
    }
  };

  const submitPasswordReset = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const data = new FormData(event.currentTarget);
    const password = String(data.get("new_password") || "");
    if (password !== String(data.get("confirm_password") || "")) {
      setError("Your passwords do not match.");
      setBusy(false);
      return;
    }
    try {
      const result = await confirmPasswordReset(
        pendingEmail,
        String(data.get("code") || ""),
        password,
      );
      setLoginEmail(pendingEmail);
      setScreen("login");
      setNotice(result.message);
    } catch (resetError) {
      setError(resetError instanceof Error ? resetError.message : "Unable to reset your password.");
    } finally {
      setBusy(false);
    }
  };

  const resendPasswordReset = async () => {
    setBusy(true);
    setError("");
    try {
      await requestPasswordReset(pendingEmail);
      setNotice("If an active account uses this email, a reset code has been sent.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to request a reset code.");
    } finally {
      setBusy(false);
    }
  };
  const strength = passwordStrength(newPassword);

  return <main className={`auth-experience${dark ? " auth-experience--dark" : ""}`}>
    <div className="auth-particles" aria-hidden="true">
      <i className="auth-orb auth-orb-one" />
      <i className="auth-orb auth-orb-two" />
      <i className="auth-orb auth-orb-three" />
    </div>
    <section className="auth-showcase" aria-label="ShinecoreX CRM">
      <div className="auth-showcase-kicker"><span className="auth-kicker-mark" />A more considered way to manage growth</div>
      <div className="auth-showcase-copy">
        <p className="auth-overline">SHINECOREX · REAL ESTATE CRM</p>
        <h1>Bring every<br /><em>opportunity</em><br />into focus.</h1>
        <p className="auth-showcase-description">A secure workspace for your people, properties and the conversations that move business forward.</p>
        <div className="auth-showcase-note">
          <span className="auth-secure-icon"><Icon name="check" size={17} /></span>
          <span><b>Built for your team</b><small>Protected access. Clear next steps.</small></span>
        </div>
      </div>
      <div className="auth-orbit auth-orbit-large" aria-hidden="true"><i /><b /><span /></div>
      <div className="auth-showcase-footer"><span>01</span><i /><span>YOUR BUSINESS, IN SYNC</span></div>
    </section>
    <section className="auth-panel-premium">
      <div className="auth-panel-top">
        <CompanyLogo variant={dark ? "dark" : "light"} className="auth-company-logo" />
        <button className="auth-theme-toggle" type="button" onClick={toggleTheme} aria-label={`Switch to ${dark ? "light" : "dark"} mode`}>
          <Icon name={dark ? "sun" : "moon"} size={16} />
          <span>{dark ? "Light" : "Dark"}</span>
        </button>
      </div>
      <article
        className="auth-glass-card"
        onPointerMove={tiltCard}
        onPointerLeave={(event) => {
          event.currentTarget.style.setProperty("--tilt-x", "0deg");
          event.currentTarget.style.setProperty("--tilt-y", "0deg");
        }}
      >
        <div className="auth-card-shine" aria-hidden="true" />
        {screen === "login" && <div className="auth-screen-panel" key="login">
          <div className="auth-card-heading">
            <span className="auth-overline">SECURE WORKSPACE</span>
            <h2>Welcome back</h2>
            <p>Sign in to your ShinecoreX CRM account.</p>
          </div>
          <form className="auth-fields" onSubmit={submitLogin}>
            <label htmlFor="login-email">Work email</label>
            <input id="login-email" name="email" type="email" required autoComplete="username" placeholder="name@company.com" value={loginEmail} onChange={(event) => setLoginEmail(event.target.value)} />
            <div className="auth-label-row"><label htmlFor="login-password">Password</label><button type="button" className="auth-text-button" onClick={() => transitionTo("forgot")}>Forgot password?</button></div>
            <div className="auth-password-wrap">
              <input id="login-password" name="password" type={showPassword ? "text" : "password"} required autoComplete="current-password" placeholder="Enter your password" />
              <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "Hide" : "Show"}</button>
            </div>
            <div className="auth-form-options">
              <label className="auth-checkbox"><input type="checkbox" name="remember_me" /><span>Remember me</span></label>
              <button type="button" className="auth-text-button" onClick={() => void resendVerification()}>Resend verification code</button>
            </div>
            {error && <p className="auth-message auth-message-error" role="alert">{error}</p>}
            {notice && <p className="auth-message auth-message-success" role="status">{notice}</p>}
            <button className="auth-primary-button" type="submit" disabled={busy}>
              <span>{busy ? "Signing in…" : "Sign in to workspace"}</span><Icon name="arrow" size={17} />
            </button>
          </form>
          <div className="auth-divider"><span>OR CONTINUE WITH</span></div>
          <div className="auth-provider-row">
            <button type="button" className="auth-provider" disabled={!authConfiguration?.providers.google} title="Google identity sign-in requires administrator configuration">
              <span className="auth-google-mark">G</span>Google
            </button>
            <button type="button" className="auth-provider" disabled={!authConfiguration?.providers.microsoft} title="Microsoft Entra sign-in requires administrator configuration">
              <span className="auth-microsoft-mark"><i /><i /><i /><i /></span>Microsoft
            </button>
          </div>
          <p className="auth-provider-note">
            {!authConfiguration?.providers.google && !authConfiguration?.providers.microsoft
              ? "Google and Microsoft sign-in are unavailable until identity-provider OAuth is configured by your administrator."
              : "Use a configured identity provider to sign in."}
          </p>
          <p className="auth-switch">New to ShinecoreX? <button type="button" onClick={() => transitionTo("signup")}>Create an account</button></p>
        </div>}

        {screen === "signup" && <div className="auth-screen-panel" key="signup">
          <div className="auth-card-heading">
            <span className="auth-overline">JOIN YOUR WORKSPACE</span>
            <h2>Create your account</h2>
            <p>Set up your verified ShinecoreX team profile.</p>
          </div>
          <form className="auth-fields auth-fields-compact" onSubmit={submitSignup}>
            <label htmlFor="signup-name">Full name</label>
            <input id="signup-name" name="display_name" required minLength={2} maxLength={120} autoComplete="name" placeholder="Your full name" />
            <label htmlFor="signup-email">Work email</label>
            <input id="signup-email" name="email" type="email" required maxLength={254} autoComplete="email" placeholder="name@company.com" />
            <label htmlFor="signup-phone">Phone number</label>
            <input id="signup-phone" name="phone" type="tel" required minLength={10} maxLength={24} autoComplete="tel" placeholder="+91 98765 43210" />
            <label htmlFor="signup-password">Password</label>
            <div className="auth-password-wrap">
              <input id="signup-password" name="password" type={showPassword ? "text" : "password"} required minLength={12} maxLength={72} autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="At least 12 characters" />
              <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "Hide" : "Show"}</button>
            </div>
            <div className={`auth-strength auth-strength-${strength.score}`} aria-live="polite">
              <div><span>Password strength</span><b>{newPassword ? strength.label : "Not entered"}</b></div>
              <i><span style={{ width: `${strength.score * 25}%` }} /></i>
            </div>
            <label htmlFor="signup-confirm">Confirm password</label>
            <div className="auth-password-wrap">
              <input id="signup-confirm" name="confirm_password" type={showPassword ? "text" : "password"} required minLength={12} maxLength={72} autoComplete="new-password" placeholder="Re-enter your password" />
              <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "Hide" : "Show"}</button>
            </div>
            {error && <p className="auth-message auth-message-error" role="alert">{error}</p>}
            <button className="auth-primary-button" type="submit" disabled={busy || !authConfiguration?.email_verification_configured}>
              <span>{busy ? "Creating account…" : "Create account"}</span><Icon name="arrow" size={17} />
            </button>
            {!authConfiguration?.email_verification_configured && <p className="auth-config-note" role="status">Email verification needs SMTP configuration. Contact your CRM administrator to enable account creation.</p>}
          </form>
          <p className="auth-switch">Already have an account? <button type="button" onClick={() => transitionTo("login")}>Sign in</button></p>
        </div>}

        {screen === "verify-signup" && <div className="auth-screen-panel" key="verify-signup">
          <div className="auth-card-heading">
            <span className="auth-overline">EMAIL VERIFICATION</span>
            <h2>Check your inbox{pendingName ? `, ${pendingName.split(" ")[0]}` : ""}.</h2>
            <p>Enter the 6-digit code sent to <b>{pendingEmail}</b>. It expires in 10 minutes.</p>
          </div>
          <form className="auth-fields auth-code-form" onSubmit={submitEmailVerification}>
            <label htmlFor="signup-code">Verification code</label>
            <input id="signup-code" name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} minLength={6} autoComplete="one-time-code" required placeholder="000000" />
            {error && <p className="auth-message auth-message-error" role="alert">{error}</p>}
            {notice && <p className="auth-message auth-message-success" role="status">{notice}</p>}
            <button className="auth-primary-button" type="submit" disabled={busy}><span>{busy ? "Verifying…" : "Verify and continue"}</span><Icon name="arrow" size={17} /></button>
          </form>
          <p className="auth-switch">Didn’t receive a code? <button type="button" disabled={busy} onClick={() => void resendVerification()}>Send a new code</button></p>
          <p className="auth-switch auth-secondary-switch"><button type="button" onClick={() => transitionTo("signup")}>Back to account details</button></p>
        </div>}

        {screen === "forgot" && <div className="auth-screen-panel" key="forgot">
          <div className="auth-card-heading">
            <span className="auth-overline">ACCOUNT RECOVERY</span>
            <h2>Reset your password</h2>
            <p>We’ll send a one-time code to the email address on your account.</p>
          </div>
          <form className="auth-fields" onSubmit={submitForgotPassword}>
            <label htmlFor="forgot-email">Work email</label>
            <input id="forgot-email" name="email" type="email" required autoComplete="email" defaultValue={loginEmail} placeholder="name@company.com" />
            {error && <p className="auth-message auth-message-error" role="alert">{error}</p>}
            <button className="auth-primary-button" type="submit" disabled={busy}><span>{busy ? "Sending code…" : "Send reset code"}</span><Icon name="arrow" size={17} /></button>
          </form>
          <p className="auth-switch"><button type="button" onClick={() => transitionTo("login")}>Back to sign in</button></p>
        </div>}

        {screen === "reset" && <div className="auth-screen-panel" key="reset">
          <div className="auth-card-heading">
            <span className="auth-overline">SECURE PASSWORD RESET</span>
            <h2>Choose a new password</h2>
            <p>Use the reset code sent to <b>{pendingEmail}</b>.</p>
          </div>
          <form className="auth-fields auth-fields-compact" onSubmit={submitPasswordReset}>
            <label htmlFor="reset-code">Reset code</label>
            <input id="reset-code" name="code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} minLength={6} autoComplete="one-time-code" required placeholder="000000" />
            <label htmlFor="reset-password">New password</label>
            <div className="auth-password-wrap">
              <input id="reset-password" name="new_password" type={showPassword ? "text" : "password"} required minLength={12} maxLength={72} autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} placeholder="At least 12 characters" />
              <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "Hide" : "Show"}</button>
            </div>
            <div className={`auth-strength auth-strength-${strength.score}`} aria-live="polite">
              <div><span>Password strength</span><b>{newPassword ? strength.label : "Not entered"}</b></div>
              <i><span style={{ width: `${strength.score * 25}%` }} /></i>
            </div>
            <label htmlFor="reset-confirm">Confirm new password</label>
            <div className="auth-password-wrap">
              <input id="reset-confirm" name="confirm_password" type={showPassword ? "text" : "password"} required minLength={12} maxLength={72} autoComplete="new-password" placeholder="Re-enter your password" />
              <button type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "Hide" : "Show"}</button>
            </div>
            {error && <p className="auth-message auth-message-error" role="alert">{error}</p>}
            <button className="auth-primary-button" type="submit" disabled={busy}><span>{busy ? "Updating password…" : "Update password"}</span><Icon name="arrow" size={17} /></button>
          </form>
          {error && <p className="auth-message auth-message-error" role="alert">{error}</p>}
          {notice && <p className="auth-message auth-message-success" role="status">{notice}</p>}
          <p className="auth-switch">Need another code? <button type="button" disabled={busy} onClick={() => void resendPasswordReset()}>Request a new reset code</button></p>
        </div>}
      </article>
      <footer className="auth-panel-footer"><span>© {new Date().getFullYear()} ShinecoreX</span><span>Secure CRM workspace</span></footer>
    </section>
  </main>;
}

function Metric({ icon, label, value, delta, color }: { icon: IconName; label: string; value: string; delta: string; color: string }) {
  return <article className="metric card"><div className={`metric-icon ${color}`}><Icon name={icon}/></div><div className="metric-top"><span>{label}</span><button><Icon name="more" size={17}/></button></div><strong>{value}</strong><small>{delta}</small></article>;
}

function RevenueChart({
  values,
  labels,
}: { values: number[]; labels: string[] }) {
  const [shouldAnimate, setShouldAnimate] = useState(() => values.length > 0);
  useEffect(() => {
    if (values.length > 0) setShouldAnimate(true);
  }, [values.length]);
  const max = Math.max(...values, 1);
  const points = values.map((value, index) => {
    const x = 20 + index * (660 / Math.max(1, values.length - 1));
    const y = 190 - (value / max) * 150;
    return { x, y };
  });
  const line = points.map((point, index) => `${index ? "L" : "M"}${point.x} ${point.y}`).join(" ");
  const area = points.length ? `${line} L680 215 L20 215Z` : "";
  const total = values.reduce((sum, value) => sum + value, 0);
  const hasData = values.some((value) => value > 0);
  return <div className="chart-box">
    <div className="chart-head"><div><span className="section-kicker">WON DEAL VALUE BY UPDATE DATE</span><h3>{formatINR(total)} <small>CRM data</small></h3></div><span className="calendar-timezone">INR</span></div>
    {hasData ? <svg className="line-chart" viewBox="0 0 700 230" preserveAspectRatio="none" aria-label="Won deal value line chart">
      <defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#1475e5" stopOpacity=".24"/><stop offset="1" stopColor="#1475e5" stopOpacity="0"/></linearGradient></defs>
      {[30,80,130,180].map(y => <line key={y} x1="20" y1={y} x2="680" y2={y} className="gridline"/>)}
      <path className={shouldAnimate ? "chart-area chart-area-animated" : "chart-area"} d={area} fill="url(#fill)"/>
      <path className={shouldAnimate ? "chart-line chart-line-animated" : "chart-line"} d={line} pathLength={1} fill="none" stroke="#1475e5" strokeWidth="4" strokeLinecap="round"/>
      {points.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r="4" fill="#fff" stroke="#1475e5" strokeWidth="3"/>)}
    </svg> : <div className="chart-no-data"><Icon name="chart" size={20}/><span>No data yet</span></div>}
    {hasData && <div className="chart-labels">{labels.map((label) => <span key={label}>{label}</span>)}</div>}
  </div>;
}

function Dashboard({ setPage, employeeName, reloadKey, onLinkTelegram, soundReady, soundError, onEnableSound, desktopNotificationStatus, desktopNotificationError, onEnableDesktopNotifications }: { setPage: (p: Page) => void; employee: boolean; employeeName: string; reloadKey: number; onLinkTelegram: () => void; soundReady: boolean; soundError: string; onEnableSound: () => void; desktopNotificationStatus: DesktopNotificationStatus; desktopNotificationError: string; onEnableDesktopNotifications: () => void }) {
  const [overview, setOverview] = useState<DashboardOverview | null>(null);
  const [error, setError] = useState("");
  const [localReload, setLocalReload] = useState(0);
  useEffect(() => {
    let active = true;
    let loading = false;
    const refresh = () => {
      if (loading) return;
      loading = true;
      getDashboardOverview()
        .then((result) => {
          if (!active) return;
          setOverview(result);
          setError("");
        })
        .catch((loadError) => {
          if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load CRM data.");
        })
        .finally(() => { loading = false; });
    };
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [reloadKey, localReload]);
  const now = new Date();
  const metrics = overview?.metrics;
  const recentLeads = (overview?.recent_leads || []).filter((lead) => {
    const name = leadDisplayName(lead).toLowerCase();
    return name !== "name not provided"
      && name !== "new customer"
      && name !== "customer inquiry"
      && name !== "customer enquiry";
  }).slice(0, 4);
  const upcoming = overview?.upcoming_visits || [];
  const money = (amount: number) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 0,
  }).format(amount);
  const pipelineColors: Record<string, string> = {
    "New opportunities": "#1475e5",
    "Site visit": "#7558d9",
    Proposal: "#e9a43a",
    Negotiation: "#ec6b77",
    "Property booked": "#0f8b8d",
    Won: "#20a779",
  };
  const pipelineStages = overview?.pipeline || [];
  const maxPipelineCount = Math.max(1, ...pipelineStages.map((stage) => stage.count));
  const revenueValues = overview?.monthly_revenue || [];
  const revenueLabels = revenueValues.map(({ month }) => {
    const [year, monthNumber] = month.split("-").map(Number);
    return new Date(Date.UTC(year, monthNumber - 1, 1))
      .toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" })
      .toUpperCase();
  });
  if (!overview) {
    return <div className="page reference-dashboard">
      <PageHead eyebrow="WORKSPACE OVERVIEW" title="Dashboard" text="Your CRM workspace at a glance." />
      {error ? <EmptyState icon="chart" title="Dashboard unavailable" description={error} actionLabel="Try again" onAction={() => setLocalReload((value) => value + 1)} /> : <LoadingSkeleton rows={5} />}
    </div>;
  }
  return <div className="page reference-dashboard">
    <div className="reference-page-head">
      <div><span className="eyebrow">WORKSPACE OVERVIEW</span><h1>Dashboard</h1><p>{now.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" })}</p></div>
      <div className="head-actions"><DesktopNotificationControl status={desktopNotificationStatus} error={desktopNotificationError} onEnable={onEnableDesktopNotifications}/>{!soundReady && <Button secondary icon="bell" className="dashboard-enable-sound" onClick={onEnableSound}>Enable notification sound</Button>}<Button secondary icon="chat" onClick={onLinkTelegram}>Link Telegram</Button><Button secondary icon="chart" onClick={() => setPage("Reports")}>View reports</Button><Button icon="plus" onClick={() => setPage("Leads")}>New lead</Button></div>
    </div>
    {soundError && <p className="dashboard-sound-error" role="alert">{soundError}</p>}
    {error && <p className="auth-error" role="alert">{error}</p>}
    <section className="reference-welcome">
      <div className="reference-welcome-art"/>
      <CompanyLogo variant="dark" className="dashboard-company-logo" />
      <div className="reference-welcome-copy"><span>SALES WORKSPACE</span><h2>Welcome back, {employeeName || "Team"}.</h2><p>You have {metrics?.active_deal_count ?? 0} active {metrics?.active_deal_count === 1 ? "deal" : "deals"}. Review your pipeline and pick up the latest site visit requests.</p><button onClick={() => setPage("Bookings")}><Icon name="calendar" size={15}/> Review bookings <Icon name="arrow" size={14}/></button></div>
    </section>
    <div className="reference-metrics">
      <Metric icon="users" label="Total leads" value={String(metrics?.lead_count ?? 0)} delta={`${metrics?.qualified_count ?? 0} qualified`} color="blue"/>
      <Metric icon="building" label="Total properties" value={String(metrics?.property_count ?? 0)} delta={`${metrics?.demo_property_count ?? 0} labelled demo`} color="violet"/>
      <Metric icon="deal" label="Active deals" value={String(metrics?.active_deal_count ?? 0)} delta={`${metrics?.negotiation_count ?? 0} in negotiation`} color="amber"/>
      <Metric icon="chart" label="Open pipeline value" value={money(metrics?.pipeline_value ?? 0)} delta="Across active stages" color="green"/>
    </div>
    <div className="reference-dashboard-grid">
      <RevenueChart values={revenueValues.map((item) => item.revenue)} labels={revenueLabels}/>
      <section className="reference-pipeline card">
        <div className="section-title"><div><span className="section-kicker">SALES PIPELINE</span><h3>Pipeline by stage</h3></div><button onClick={() => setPage("Deals")}><Icon name="arrow" size={14}/></button></div>
        <div className="reference-pipeline-bars">{pipelineStages.length && pipelineStages.some((stage) => stage.count > 0) ? pipelineStages.map(({ stage, count }) => <div key={stage}><span>{stage}</span><b>{count}</b><i><em style={{width: `${(count / maxPipelineCount) * 100}%`, background: pipelineColors[stage] || "#1475e5"}}/></i></div>) : <div className="chart-no-data"><Icon name="chart" size={18}/><span>No data yet</span></div>}</div>
      </section>
    </div>
    <div className="reference-dashboard-bottom">
      <section className="card reference-recent"><div className="section-title"><div><span className="section-kicker">RECENT LEADS</span><h3>Recent leads</h3></div><button onClick={() => setPage("Leads")}>View all</button></div>{recentLeads.map((lead) => <button className="reference-lead-row" key={lead.id} onClick={() => setPage("Leads")}><Avatar initials={customerInitials(lead.customer_name, lead.source)} size="sm"/><div><b><CustomerName name={lead.customer_name} channel={lead.source}/></b><span>{lead.property_name || "No property linked"}{lead.property_location ? ` · ${lead.property_location}` : ""}{lead.assigned_to_name ? ` · ${lead.assigned_to_name}` : ""}</span></div><Badge tone={lead.status === "Converted" || lead.status === "Closed Won" ? "green" : "blue"}>{lead.status}</Badge></button>)}{recentLeads.length === 0 && <EmptyState icon="users" title="No leads yet" description="New enquiries will appear here as your team adds them." actionLabel="View leads" onAction={() => setPage("Leads")} />}</section>
      <section className="card reference-agenda"><div className="section-title"><div><span className="section-kicker">UPCOMING SITE VISITS</span><h3>{upcoming.length} next</h3></div><button onClick={() => setPage("Calendar")}><Icon name="calendar" size={16}/></button></div>{upcoming.map((visit)=><button className="reference-agenda-row" key={visit.id} onClick={()=>setPage("Bookings")}><time>{new Date(visit.starts_at).toLocaleDateString("en-IN",{day:"2-digit",month:"short",timeZone:"Asia/Kolkata"})}</time><i/><div><b><CustomerName name={visit.customer_name}/></b><span>{visit.property_name}{visit.location ? ` · ${visit.location}` : ""} · {new Date(visit.starts_at).toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit",timeZone:"Asia/Kolkata"})}{visit.assigned_to_name ? ` · ${visit.assigned_to_name}` : ""}</span></div></button>)}{upcoming.length===0&&<EmptyState icon="calendar" title="No upcoming visits" description="Scheduled customer tours will appear here." actionLabel="View bookings" onAction={() => setPage("Bookings")} />}</section>
    </div>
  </div>;
}

type BookingStatus = CrmSiteVisit["status"];
type BookingRecord = {
    id: string;
    reference: string;
    leadId: string;
    customer: string;
    contact: string;
    email: string;
    emailStatus: CrmSiteVisit["email_status"];
    emailSubmittedAt: string | null;
    propertyId: string;
    propertySource: CrmSiteVisit["property_source"];
    availabilityStatus: CrmSiteVisit["availability_status"];
    property: string;
    propertyType: string | null;
    propertyPrice: number | null;
    location: string;
    propertyImage: string | null;
    customerLocation: string;
    assignedTo: string | null;
    date: string;
    time: string;
    createdAt: string;
    employee: string;
    source: string;
    status: BookingStatus;
    notes: string;
    history: CrmSiteVisit["history"];
  };

  function bookingSourceLabel(source: string) {
    if (source === "CRM") return "Manual";
    if (source === "live_chat" || source === "live-chat") return "Live chat";
    return source;
  }

function Bookings({ reloadKey, onChanged, onStartReservation, initialVisitId, onInitialVisitOpened, user, initialDraft, clearDraft }: {
  reloadKey: number;
  onChanged: () => void;
  onStartReservation: (booking: BookingRecord) => void;
  initialVisitId: string | null;
  onInitialVisitOpened: () => void;
  user: CrmUser;
  initialDraft: ReservationDraft | null;
  clearDraft: () => void;
}) {
    const [bookingTab, setBookingTab] = useState<"site-visits" | "property-reservations">("site-visits");
    const [bookings, setBookings] = useState<BookingRecord[]>([]);
    const [properties, setProperties] = useState<CrmProperty[]>([]);
    const [employees, setEmployees] = useState<CrmEmployee[]>([]);
    const [loading, setLoading] = useState(true);
    const [hasLoaded, setHasLoaded] = useState(false);
    const [loadError, setLoadError] = useState("");
    const [query, setQuery] = useState("");
    const [serverQuery, setServerQuery] = useState("");
    const [statusFilter, setStatusFilter] = useState("All bookings");
    const [assignedFilter, setAssignedFilter] = useState("");
    const [dateFrom, setDateFrom] = useState("");
    const [dateTo, setDateTo] = useState("");
    const [page, setPage] = useState(1);
    const [totalBookings, setTotalBookings] = useState(0);
    const [calendarView, setCalendarView] = useState(false);
    const [editing, setEditing] = useState<BookingRecord | null>(null);
    const [showForm, setShowForm] = useState(false);
    const [bookingSaving, setBookingSaving] = useState(false);
    const [bookingFormError, setBookingFormError] = useState("");
    const [rescheduling, setRescheduling] = useState(false);
    const [viewing, setViewing] = useState<BookingRecord | null>(null);
    const [previewImage, setPreviewImage] = useState<string | null>(null);
    const [cancelTarget, setCancelTarget] = useState<BookingRecord | null>(null);
    const [telegramLink, setTelegramLink] = useState<{ siteVisitId: string; link: string; expiresAt: string } | null>(null);
    const [telegramLinkBusy, setTelegramLinkBusy] = useState(false);
    const [telegramLinkError, setTelegramLinkError] = useState("");
    const [emailRetryBusy, setEmailRetryBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const [calendarMonth, setCalendarMonth] = useState(() => {
      const current = kolkataDateParts(new Date());
      return new Date(Date.UTC(Number(current.year), Number(current.month) - 1, 1));
    });
    useEffect(() => {
      if (initialDraft) setBookingTab("property-reservations");
    }, [initialDraft]);
    const calendarYear = calendarMonth.getUTCFullYear();
    const calendarMonthIndex = calendarMonth.getUTCMonth();
    const calendarDays = useMemo(() => {
      const firstWeekday = new Date(Date.UTC(calendarYear, calendarMonthIndex, 1)).getUTCDay();
      const firstDay = new Date(Date.UTC(calendarYear, calendarMonthIndex, 1 - firstWeekday));
      return Array.from({ length: 42 }, (_, index) => new Date(Date.UTC(
        firstDay.getUTCFullYear(),
        firstDay.getUTCMonth(),
        firstDay.getUTCDate() + index,
      )));
    }, [calendarYear, calendarMonthIndex]);
    const bookingMonthTitle = new Intl.DateTimeFormat("en-IN", {
      month: "long", year: "numeric", timeZone: "UTC",
    }).format(calendarMonth);

    const visible = bookings.filter((booking) => {
      const matchesQuery = [booking.id, booking.reference, booking.customer, booking.contact, booking.email, booking.property, booking.location, booking.employee]
        .some((value) => value.toLowerCase().includes(query.toLowerCase()));
      const matchesStatus = statusFilter === "All bookings" || (statusFilter === "AI Agent requests" ? booking.source === "AI Agent" : booking.status === statusFilter);
      const matchesAssignee = !assignedFilter || booking.assignedTo === assignedFilter;
      return matchesQuery && matchesStatus && matchesAssignee;
    });
    const refresh = async (showLoading = true): Promise<boolean> => {
      if (showLoading) setLoading(true);
      try {
        const visitData = await listSiteVisits({
            q: serverQuery || undefined,
            status: statusFilter === "All bookings" || statusFilter === "AI Agent requests" ? undefined : statusFilter,
            source: statusFilter === "AI Agent requests" ? "AI Agent" : undefined,
            assigned_to: assignedFilter || undefined,
            from: dateFrom || undefined,
            to: dateTo || undefined,
            page,
            limit: 100,
          });
        const mappedBookings = visitData.site_visits.map((visit) => {
          const date = new Date(visit.starts_at);
          const dateParts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
          const getDatePart = (type: string) => dateParts.find((part) => part.type === type)?.value ?? "";
          const dateInput = `${getDatePart("year")}-${getDatePart("month")}-${getDatePart("day")}`;
          return {
            id: visit.id,
            reference: visit.reference,
            leadId: visit.lead_id,
            customer: visit.customer_name,
            contact: visit.phone,
            email: visit.email || "",
            emailStatus: visit.email_status,
            emailSubmittedAt: visit.email_submitted_at,
            propertyId: visit.property_id || visit.source_property_id,
            propertySource: visit.property_source,
            availabilityStatus: visit.availability_status,
            property: visit.property_name,
            propertyType: visit.property_type || null,
            propertyPrice: visit.property_price == null ? null : Number(visit.property_price),
            location: [visit.location, visit.city].filter(Boolean).join(", "),
            propertyImage: visit.property_image
              || properties.find((property) => property.id === visit.property_id)?.images[0]
              || stockPropertyImageForName(visit.property_name),
            customerLocation: visit.customer_location || "",
            date: dateInput,
            time: date.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }),
            createdAt: visit.created_at,
            assignedTo: visit.assigned_to,
            employee: visit.assigned_to_name || (visit.status === "Pending Assignment" ? "Employee assignment pending" : "Unassigned"),
            source: visit.source,
            status: visit.status,
            notes: visit.notes,
            history: visit.history,
          };
        });
        setBookings(mappedBookings);
        setTotalBookings(visitData.total);
        if (initialVisitId) {
          const target = mappedBookings.find((booking) => booking.id === initialVisitId);
          if (target) {
            setViewing(target);
            onInitialVisitOpened();
          }
        }
        setLoadError("");
        return true;
      } catch (loadError) {
        setLoadError(loadError instanceof Error ? loadError.message : "Unable to load site visits.");
        return false;
      } finally {
        if (showLoading) setLoading(false);
        setHasLoaded(true);
      }
    };
    useEffect(() => {
      let active = true;
      Promise.all([listProperties(), listEmployees()])
        .then(([propertyData, employeeData]) => {
          if (!active) return;
          setProperties(propertyData.properties);
          setEmployees(employeeData.users);
        })
        .catch((error: unknown) => {
          if (active) setLoadError(error instanceof Error ? error.message : "Unable to load booking options.");
        });
      return () => { active = false; };
    }, []);
    useEffect(() => {
      const timer = window.setTimeout(() => {
        setServerQuery(query.trim());
        setPage(1);
      }, 250);
      return () => window.clearTimeout(timer);
    }, [query]);
    useEffect(() => { void refresh(); }, [reloadKey, initialVisitId, serverQuery, statusFilter, assignedFilter, dateFrom, dateTo, page]);
    useEffect(() => {
      if (bookingTab !== "site-visits") return;
      const interval = window.setInterval(() => { void refresh(false); }, 15_000);
      return () => window.clearInterval(interval);
    }, [bookingTab, reloadKey, initialVisitId, serverQuery, statusFilter, assignedFilter, dateFrom, dateTo, page, properties]);
    const updateStatus = async (id: string, status: BookingStatus) => {
      try {
        await apiRequest(`/site-visits/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
        const refreshed = await refresh();
        onChanged();
        setNotice(refreshed ? `${id} ${status.toLowerCase()}.` : "The update was saved, but site visits could not refresh.");
        window.setTimeout(() => setNotice(""), 3000);
      } catch (updateError) {
        setNotice(updateError instanceof Error ? updateError.message : "Unable to update site visit.");
      }
    };
    const generateSiteVisitTelegramLink = async () => {
      if (!viewing || telegramLinkBusy) return;
      setTelegramLinkBusy(true);
      setTelegramLinkError("");
      try {
        const result = await createSiteVisitTelegramLink(viewing.id);
        setTelegramLink({ siteVisitId: viewing.id, link: result.link, expiresAt: result.expires_at });
      } catch (linkError) {
        setTelegramLinkError(linkError instanceof Error ? linkError.message : "Unable to generate a Telegram link.");
      } finally {
        setTelegramLinkBusy(false);
      }
    };
    const retryConfirmationEmail = async () => {
      if (!viewing || emailRetryBusy) return;
      setEmailRetryBusy(true);
      try {
        const result = await resendSiteVisitConfirmationEmail(viewing.id);
        setViewing((current) => current && current.id === viewing.id
          ? { ...current, emailStatus: result.status, emailSubmittedAt: result.submittedAt }
          : current);
        const refreshed = await refresh();
        onChanged();
        setNotice(refreshed
          ? "Confirmation email submitted to the mail server."
          : "Email was submitted, but the latest booking details could not be loaded.");
      } catch (emailError) {
        await refresh();
        setNotice(emailError instanceof Error ? emailError.message : "The confirmation email could not be sent.");
      } finally {
        setEmailRetryBusy(false);
        window.setTimeout(() => setNotice(""), 5000);
      }
    };
    const copySiteVisitTelegramLink = async () => {
      if (!telegramLink || telegramLink.siteVisitId !== viewing?.id) return;
      try {
        await navigator.clipboard.writeText(telegramLink.link);
        setNotice("Telegram customer link copied.");
        window.setTimeout(() => setNotice(""), 3000);
      } catch (copyError) {
        console.error("Could not copy the Telegram site-visit link.", copyError);
        setTelegramLinkError("Could not copy the link. Select and copy it manually.");
      }
    };
    const saveBooking = async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setBookingSaving(true);
      setBookingFormError("");
      const data = new FormData(event.currentTarget);
      const propertyId = String(data.get("property_id") ?? "");
      const startsAt = new Date(`${String(data.get("date"))}T${String(data.get("time"))}:00+05:30`).toISOString();
      const assignedTo = String(data.get("assigned_to") ?? "") || null;
      const next: BookingRecord = {
        id: editing?.id ?? "",
        reference: editing?.reference ?? "",
        leadId: editing?.leadId ?? "",
        customer: String(data.get("customer") ?? ""),
        contact: String(data.get("contact") ?? ""),
        email: String(data.get("email") ?? ""),
        emailStatus: editing?.emailStatus ?? "Not submitted",
        emailSubmittedAt: editing?.emailSubmittedAt ?? null,
        propertyId,
        propertySource: editing?.propertySource ?? "CRM",
        availabilityStatus: editing?.availabilityStatus ?? "Not Yet Verified",
        property: properties.find((property) => property.id === propertyId)?.name ?? "",
        propertyType: properties.find((property) => property.id === propertyId)?.property_type ?? editing?.propertyType ?? null,
        propertyPrice: properties.find((property) => property.id === propertyId)?.price ?? editing?.propertyPrice ?? null,
        location: editing?.location || properties.find((property) => property.id === propertyId)?.city || "",
        propertyImage: editing?.propertyImage ?? properties.find((property) => property.id === propertyId)?.images[0] ?? null,
        customerLocation: editing?.customerLocation ?? "",
        assignedTo,
        date: String(data.get("date") ?? ""),
        time: String(data.get("time") ?? ""),
        createdAt: editing?.createdAt ?? new Date().toISOString(),
        employee: employees.find((candidate) => candidate.id === assignedTo)?.display_name ?? "Unassigned",
        source: editing?.source ?? "CRM",
        status: rescheduling ? "Rescheduled" : editing?.status ?? "Pending Confirmation",
        notes: String(data.get("notes") ?? ""),
        history: editing?.history ?? [],
      };
      let existingBooking: {
        reference: string;
        property_name: string;
        starts_at: string;
        status: string;
      } | null = null;
      let emailSubmissionStatus: string | null = null;
      try {
        if (editing) {
          await apiRequest(`/site-visits/${editing.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              starts_at: startsAt,
              timezone: "Asia/Kolkata",
              notes: next.notes,
              customer_name: next.customer,
              phone: next.contact,
              email: next.email,
              assigned_to: next.assignedTo,
              ...(rescheduling ? { status: "Rescheduled" } : {}),
            }),
          });
        } else {
          const result = await apiRequest<{
            data: {
              already_booked?: boolean;
              existing_booking?: {
                reference: string;
                property_name: string;
                starts_at: string;
                status: string;
              } | null;
              emailCommunication?: { status: string };
            };
          }>("/site-visits", {
            method: "POST",
            body: JSON.stringify({
              customer_name: next.customer,
              phone: next.contact,
              email: next.email || undefined,
              property_id: next.propertyId,
              starts_at: startsAt,
              timezone: "Asia/Kolkata",
              source: "CRM",
              notes: next.notes,
              assigned_to: next.assignedTo,
              idempotency_key: crypto.randomUUID(),
            }),
          });
          if (result.data.already_booked && result.data.existing_booking) {
            existingBooking = result.data.existing_booking;
          }
          emailSubmissionStatus = result.data.emailCommunication?.status || null;
        }
        const refreshed = await refresh();
        onChanged();
        setShowForm(false);
        setEditing(null);
        setRescheduling(false);
        setNotice(existingBooking
          ? `Existing visit ${existingBooking.reference} · ${existingBooking.property_name} · ${new Date(existingBooking.starts_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} · ${existingBooking.status}.`
          : emailSubmissionStatus === "Failed" || emailSubmissionStatus === "Not configured"
            ? "Site visit created, but the confirmation email could not be submitted."
          : refreshed
            ? rescheduling ? "Site visit rescheduled." : editing ? "Site visit updated." : "Site visit created."
            : "The update was saved, but site visits could not refresh.");
        window.setTimeout(() => setNotice(""), 3000);
      } catch (saveError) {
        setBookingFormError(saveError instanceof Error ? saveError.message : "Unable to save site visit.");
        setNotice(saveError instanceof Error ? saveError.message : "Unable to save site visit.");
      } finally {
        setBookingSaving(false);
      }
    };
    const openNewBooking = () => { setEditing(null); setRescheduling(false); setShowForm(true); };
    const moveBookingMonth = (offset: number) => setCalendarMonth(
      new Date(Date.UTC(calendarYear, calendarMonthIndex + offset, 1)),
    );
    const statusTone = (status: BookingStatus) => status === "Confirmed" || status === "Completed" ? "green" : status === "Cancelled" ? "rose" : status === "Rescheduled" ? "violet" : "amber";
    const historyLabel = (entry: CrmSiteVisit["history"][number]) => {
      if (entry.event_type === "status_changed") return `Status changed to ${String(entry.details.next ?? "updated")}.`;
      if (entry.event_type === "rescheduled") return `Visit time changed to ${new Date(String(entry.details.next)).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}.`;
      if (entry.event_type === "reassigned") return `Assigned employee changed${entry.details.next_name ? ` to ${String(entry.details.next_name)}` : ""}.`;
      if (entry.event_type === "created") return "Site visit created.";
      return "Appointment details updated.";
    };

    return <>
      <div className="booking-central-tabs" role="tablist" aria-label="Booking records">
        <button type="button" role="tab" aria-selected={bookingTab === "site-visits"} className={bookingTab === "site-visits" ? "active" : ""} onClick={() => setBookingTab("site-visits")}>Site visits</button>
        <button type="button" role="tab" aria-selected={bookingTab === "property-reservations"} className={bookingTab === "property-reservations" ? "active" : ""} onClick={() => setBookingTab("property-reservations")}>Property reservations</button>
      </div>
      {bookingTab === "site-visits" ? <div className="page">
      <PageHead eyebrow="SITE VISITS & APPOINTMENTS" title="Bookings" text="Coordinate property tours and keep every customer visit on track." action={<Button icon="plus" onClick={openNewBooking}>Create booking</Button>} />
      <div className="stat-strip card booking-stats">
        {[["All bookings", totalBookings], ["Pending Assignment", bookings.filter((booking) => booking.status === "Pending Assignment").length], ["Pending Confirmation", bookings.filter((booking) => booking.status === "Pending Confirmation").length], ["Assigned", bookings.filter((booking) => booking.status === "Assigned").length], ["Confirmed", bookings.filter((booking) => booking.status === "Confirmed").length], ["Completed", bookings.filter((booking) => booking.status === "Completed").length], ["AI Agent requests", bookings.filter((booking) => booking.source === "AI Agent").length]].map(([label, count]) => <button key={String(label)} className={statusFilter === label ? "selected" : ""} onClick={() => { setStatusFilter(String(label)); setPage(1); }}><span>{label}</span><b>{count}</b></button>)}
      </div>
      <div className="table-card card booking-table">
        <div className="table-tools">
          <div className="search-box"><Icon name="search" /><input placeholder="Search customer, property, email or booking ID..." value={query} onChange={(event) => setQuery(event.target.value)} /></div>
          <div className="booking-filter-group">
            <select className="booking-filter" aria-label="Filter by booking status" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}>{["All bookings", "Pending Assignment", "Pending Confirmation", "Assigned", "Confirmed", "Completed", "Cancelled", "Rescheduled", "AI Agent requests"].map((status) => <option key={status}>{status}</option>)}</select>
            <select className="booking-filter" aria-label="Filter by assigned employee" value={assignedFilter} onChange={(event) => { setAssignedFilter(event.target.value); setPage(1); }}><option value="">All employees</option>{employees.map((employee) => <option value={employee.id} key={employee.id}>{employee.display_name}</option>)}</select>
            <label className="booking-date-filter">From<input type="date" value={dateFrom} max={dateTo || undefined} onChange={(event) => { setDateFrom(event.target.value); setPage(1); }} /></label>
            <label className="booking-date-filter">To<input type="date" value={dateTo} min={dateFrom || undefined} onChange={(event) => { setDateTo(event.target.value); setPage(1); }} /></label>
            <div className="view-toggle"><button className={!calendarView ? "active" : ""} onClick={() => setCalendarView(false)} aria-label="Table view"><Icon name="menu" /></button><button className={calendarView ? "active" : ""} onClick={() => setCalendarView(true)} aria-label="Calendar view"><Icon name="calendar" /></button></div>
          </div>
        </div>
        {loading && !hasLoaded ? <LoadingSkeleton rows={5} /> : calendarView ? <div className="booking-month"><div className="booking-month-title"><button onClick={() => moveBookingMonth(-1)} aria-label="Previous month">Prev</button><h3>{bookingMonthTitle}</h3><button onClick={() => moveBookingMonth(1)} aria-label="Next month">Next</button><span>{visible.length} matching visits</span></div><div className="booking-weekdays">{["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => <span key={day}>{day}</span>)}</div><div className="booking-month-grid">{calendarDays.map((date) => { const key = date.toISOString().slice(0, 10); const inMonth = date.getUTCMonth() === calendarMonthIndex; const dayBookings = visible.filter((booking) => booking.date === key); return <div className={`booking-day ${inMonth ? "" : "outside"}`} key={key}>{inMonth && <><b>{date.getUTCDate()}</b>{dayBookings.map((booking) => <button className={`booking-event ${statusTone(booking.status)}`} key={booking.id} title={`${booking.customer} · ${booking.time}`} onClick={() => { setEditing(booking); setShowForm(true); }}><span>{booking.time}</span> {booking.customer.split(" ")[0]}</button>)}</>}</div>; })}</div></div> :
        <div className="table-wrap"><table><thead><tr><th>Booking ID</th><th>Customer</th><th>Property & location</th><th>Booking date</th><th>Visit date</th><th>Assigned employee</th><th>Source</th><th>Status</th><th>Actions</th></tr></thead><tbody>{visible.map((booking) => <tr key={booking.id} className="clickable-row" tabIndex={0} onClick={() => setViewing(booking)} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); setViewing(booking); } }}><td><button className="booking-id" onClick={(event) => { event.stopPropagation(); setViewing(booking); }}>{booking.reference}</button></td><td><div className="person"><Avatar initials={customerInitials(booking.customer, booking.source)} /><div><b><CustomerName name={booking.customer} channel={booking.source}/></b>{booking.contact && <span>{booking.contact}</span>}</div></div></td><td><b className="regular">{booking.property}</b><span className="booking-location">{booking.propertyType || "Property"}{booking.propertyPrice === null ? "" : ` · ${formatINR(booking.propertyPrice)}`}</span><span className="booking-location">{booking.location}</span></td><td>{new Date(booking.createdAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", month: "short", day: "numeric", year: "numeric" })}</td><td><b>{new Date(`${booking.date}T12:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", month: "short", day: "numeric", year: "numeric" })}</b><span className="booking-location">{booking.time} IST</span></td><td>{booking.employee}</td><td><Badge tone={booking.source === "Telegram" ? "blue" : booking.source === "AI Agent" ? "violet" : "blue"}>{bookingSourceLabel(booking.source)}</Badge></td><td><Badge tone={statusTone(booking.status)}>{booking.status}</Badge></td><td onClick={(event) => event.stopPropagation()}><div className="booking-actions"><button title="Edit booking" onClick={() => { setEditing(booking); setShowForm(true); }}>Edit / assign</button>{(booking.status === "Pending Confirmation" || booking.status === "Assigned" || booking.status === "Rescheduled") && <button onClick={() => updateStatus(booking.id, "Confirmed")}>Confirm</button>}{booking.status === "Confirmed" && <button onClick={() => updateStatus(booking.id, "Completed")}>Complete visit</button>}        {booking.status === "Completed" && booking.propertySource === "CRM" && <button onClick={() => onStartReservation(booking)}>Create reservation</button>}{booking.status !== "Cancelled" && booking.status !== "Completed" && <button onClick={() => { setEditing(booking); setRescheduling(true); setShowForm(true); }}>Reschedule</button>}{booking.status !== "Cancelled" && booking.status !== "Completed" && <button className="cancel-booking" onClick={() => setCancelTarget(booking)}>Cancel</button>}</div></td></tr>)}</tbody></table>{!loading && !visible.length && <EmptyState icon="calendar" title="No matching site visits" description="Create a booking or adjust your search and filters." actionLabel={query || statusFilter !== "All bookings" ? "Clear filters" : "Create booking"} onAction={() => { if (query || statusFilter !== "All bookings") { setQuery(""); setStatusFilter("All bookings"); setAssignedFilter(""); setDateFrom(""); setDateTo(""); } else openNewBooking(); }} />}</div>}
        <div className="booking-pagination"><span>{totalBookings} matching site visits · Page {page} of {Math.max(1, Math.ceil(totalBookings / 100))}</span><div><Button secondary disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</Button><Button secondary disabled={page >= Math.ceil(totalBookings / 100)} onClick={() => setPage((current) => Math.min(Math.ceil(totalBookings / 100), current + 1))}>Next</Button></div></div>
      </div>
      {loadError && <p className="auth-error" role="alert">{loadError}</p>}
      {!loading && loadError && <div className="booking-empty">Site visits could not be loaded.</div>}
      {notice && <div className="booking-toast" role="status">{notice}</div>}
      {showForm && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !bookingSaving) { setShowForm(false); setEditing(null); setRescheduling(false); } }}><div className="modal booking-modal"><header><div><span className="eyebrow">{rescheduling ? "CHANGE VISIT TIME" : editing ? "UPDATE APPOINTMENT" : "SITE VISIT"}</span><h2>{rescheduling ? `Reschedule ${editing?.reference}` : editing ? `Edit ${editing.reference}` : "Create booking"}</h2></div><button onClick={() => { setShowForm(false); setEditing(null); setRescheduling(false); }} disabled={bookingSaving} aria-label="Close"><Icon name="close" /></button></header><form onSubmit={saveBooking}><div className="form-grid"><label>Customer name<input name="customer" required defaultValue={editing?.customer} placeholder="Customer name" /></label><label>Contact number<input name="contact" required defaultValue={editing?.contact} placeholder="+91 00000 00000" /></label><label>Email address<input name="email" type="email" defaultValue={editing?.email} placeholder="name@email.com" /></label><label>Property<select name="property_id" required defaultValue={editing?.propertyId ?? ""} disabled={Boolean(editing)}><option value="" disabled>Select property</option>{properties.map((property) => <option value={property.id} key={property.id}>{property.name} · {property.city}</option>)}</select></label><label>Visit date<input name="date" type="date" required defaultValue={editing?.date ?? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + 86400000))} /></label><label>Visit time<input name="time" type="time" required defaultValue={editing?.time ?? "14:00"} /></label><label>Assigned employee<select name="assigned_to" defaultValue={editing?.assignedTo ?? ""}><option value="">Unassigned</option>{editing?.assignedTo && !employees.some((candidate) => candidate.id === editing.assignedTo) && <option value={editing.assignedTo}>{editing.employee} (inactive)</option>}{employees.map((candidate) => <option value={candidate.id} key={candidate.id}>{candidate.display_name}</option>)}</select></label></div><p>{editing?.location || "Property location is shown after selection."} · Times are in Asia/Kolkata.</p><label>Additional notes<textarea name="notes" defaultValue={editing?.notes} placeholder="Visit preferences, accessibility needs or follow-up notes..." /></label>{bookingFormError && <p className="modal-error" role="alert">{bookingFormError}</p>}<footer><Button secondary onClick={() => { setShowForm(false); setEditing(null); setRescheduling(false); }} disabled={bookingSaving}>Cancel</Button><Button type="submit" disabled={bookingSaving}>{bookingSaving ? "Saving..." : rescheduling ? "Save new visit time" : editing ? "Save changes" : "Create site visit"}</Button></footer></form></div></div>}
      {viewing && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setViewing(null); }}><div className="modal booking-details"><header><div><span className="eyebrow">SITE VISIT · {viewing.reference}</span><h2>{viewing.customer}</h2></div><button onClick={() => setViewing(null)} aria-label="Close"><Icon name="close" /></button></header>
        <button type="button" className="booking-property-image" onClick={() => setPreviewImage(viewing.propertyImage || stockPropertyImageForName(viewing.property))} aria-label={`Preview ${viewing.property}`}><img src={viewing.propertyImage || stockPropertyImageForName(viewing.property)} alt={viewing.property} onError={(event) => { event.currentTarget.src = stockPropertyImageForName(viewing.property); }}/></button>
        <div className="booking-detail-grid">
          <div><span>PROPERTY</span><b>{viewing.property}</b></div><div><span>PROPERTY TYPE & PRICE</span><b>{viewing.propertyType || "Not recorded"}{viewing.propertyPrice === null ? "" : ` · ${formatINR(viewing.propertyPrice)}`}</b></div>
          <div><span>PROPERTY SOURCE</span><b>{viewing.propertySource} · {viewing.propertyId}</b></div><div><span>BOOKING CREATED</span><b>{new Date(viewing.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST</b></div>
          <div><span>LOCATION</span><b>{viewing.location}</b></div><div><span>MEETING LOCATION</span><b>{viewing.customerLocation || "Not specified"}</b></div>
          <div><span>DATE & TIME</span><b>{viewing.date} · {viewing.time} IST</b></div><div><span>AVAILABILITY</span><b>{viewing.availabilityStatus}</b></div>
          <div><span>CUSTOMER CONTACT</span><b>{viewing.contact}</b></div><div><span>ASSIGNED EMPLOYEE</span><b>{viewing.employee}</b></div>
          <div><span>CUSTOMER EMAIL</span><b>{viewing.email || "Not provided"}</b></div>
          <div><span>CONFIRMATION EMAIL</span><b>{viewing.emailStatus}{viewing.emailStatus === "Submitted" && viewing.emailSubmittedAt ? ` · ${new Date(viewing.emailSubmittedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}` : ""}</b></div>
          <div><span>VISIT SOURCE</span><b>{bookingSourceLabel(viewing.source)}</b></div><div><span>STATUS</span><Badge tone={statusTone(viewing.status)}>{viewing.status}</Badge></div>
          <div className="booking-detail-notes"><span>ADDITIONAL NOTES</span><ReadableData value={viewing.notes} emptyText="No notes added."/></div>
        </div>
        {viewing.source !== "Telegram" && <div className="booking-history">
          <span>TELEGRAM CUSTOMER LINK</span>
          <p>Generate a one-time link so the customer can connect this site visit to Telegram notifications.</p>
          <Button type="button" secondary disabled={telegramLinkBusy} onClick={() => void generateSiteVisitTelegramLink()}>
            {telegramLinkBusy ? "Generating link..." : "Generate Telegram link"}
          </Button>
          {telegramLink?.siteVisitId === viewing.id && <div>
            <input aria-label="Telegram site visit linking link" readOnly value={telegramLink.link}/>
            <Button type="button" secondary onClick={() => void copySiteVisitTelegramLink()}>Copy link</Button>
            <small>Expires {new Date(telegramLink.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</small>
          </div>}
          {telegramLinkError && <p className="auth-error" role="alert">{telegramLinkError}</p>}
        </div>}
        <div className="booking-history"><span>SAVED HISTORY</span>{viewing.history.length ? viewing.history.map((entry) => <p key={entry.id}><i />{historyLabel(entry)} <small>{new Date(entry.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}{entry.changed_by_name ? ` · ${entry.changed_by_name}` : ""}</small></p>) : <p>No history recorded yet.</p>}</div>
        <footer><Button secondary onClick={() => { setViewing(null); setTelegramLink(null); setTelegramLinkError(""); }}>Close</Button>{["Failed", "Not configured"].includes(viewing.emailStatus) && (user.role === "admin" || viewing.assignedTo === user.id) && <Button secondary disabled={emailRetryBusy} onClick={() => void retryConfirmationEmail()}>{emailRetryBusy ? "Sending email..." : viewing.emailStatus === "Not configured" ? "Send confirmation email" : "Resend confirmation email"}</Button>}{viewing.status === "Completed" && viewing.propertySource === "CRM" && <Button onClick={() => { onStartReservation(viewing); setViewing(null); }}>Create reservation</Button>}<Button onClick={() => { setEditing(viewing); setViewing(null); setShowForm(true); }}>Edit site visit</Button></footer></div></div>}
      {previewImage && <div className="modal-backdrop image-preview-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreviewImage(null); }}><section className="image-preview-modal" role="dialog" aria-modal="true" aria-label="Property image preview"><button type="button" onClick={() => setPreviewImage(null)} aria-label="Close image preview"><Icon name="close"/></button><img src={previewImage} alt="Property preview"/></section></div>}
      {cancelTarget && <ConfirmDialog title={`Cancel site visit ${cancelTarget.id}?`} message="The appointment status will change to Cancelled." confirmLabel="Cancel visit" onCancel={() => setCancelTarget(null)} onConfirm={() => updateStatus(cancelTarget.id, "Cancelled")}/>}
      </div> : <Reservations reloadKey={reloadKey} initialDraft={initialDraft} clearDraft={clearDraft} onChanged={onChanged}/>}
    </>;
}

type ReservationDraft = {
  leadId: string;
  customerName: string;
  customerPhone: string;
  propertyId: string;
  propertyName: string;
  assignedTo: string | null;
  assignedToName: string;
};

function Reservations({
  reloadKey,
  initialDraft,
  clearDraft,
  onChanged,
}: {
  reloadKey: number;
  initialDraft: ReservationDraft | null;
  clearDraft: () => void;
  onChanged: () => void;
}) {
  const [reservations, setReservations] = useState<CrmReservation[]>([]);
  const [leads, setLeads] = useState<CrmLead[]>([]);
  const [properties, setProperties] = useState<CrmProperty[]>([]);
  const [deals, setDeals] = useState<CrmDeal[]>([]);
  const [employees, setEmployees] = useState<CrmEmployee[]>([]);
  const [summary, setSummary] = useState({ active_count: 0, confirmed_count: 0, confirmed_amount: 0 });
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<ReservationStatus | "All" | "Active">("All");
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<CrmReservation | null>(null);
  const [viewing, setViewing] = useState<CrmReservation | null>(null);
  const [cancelTarget, setCancelTarget] = useState<CrmReservation | null>(null);
  const [draft, setDraft] = useState<ReservationDraft | null>(null);
  const [telegramLink, setTelegramLink] = useState<{ reservationId: string; link: string; expiresAt: string } | null>(null);
  const [telegramLinkBusy, setTelegramLinkBusy] = useState(false);
  const [telegramLinkError, setTelegramLinkError] = useState("");

  const refresh = async (): Promise<boolean> => {
    setLoading(true);
    try {
      const [reservationData, leadData, propertyData, dealData, employeeData] = await Promise.all([
        listReservations({ q: query, status: statusFilter === "All" ? undefined : statusFilter, page, limit: pageSize }),
        listLeads({ page: 1, limit: 100 }),
        listProperties(),
        listDeals({ page: 1, limit: 100 }),
        listEmployees(),
      ]);
      setReservations(reservationData.reservations);
      setTotal(reservationData.total);
      setSummary(reservationData.summary);
      setLeads(leadData.leads);
      setProperties(propertyData.properties.filter((property) => !property.is_demo || property.id === draft?.propertyId));
      setDeals(dealData.deals);
      setEmployees(employeeData.users);
      setError("");
      return true;
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load property reservations.");
      return false;
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  };
  useEffect(() => { void refresh(); }, [reloadKey, query, statusFilter, page]);
  useEffect(() => {
    if (!initialDraft) return;
    setEditing(null);
    setDraft(initialDraft);
    setFormOpen(true);
    clearDraft();
  }, [initialDraft]);

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const payload = {
      lead_id: String(form.get("lead_id") || ""),
      property_id: String(form.get("property_id") || ""),
      deal_id: String(form.get("deal_id") || "") || null,
      assigned_to: String(form.get("assigned_to") || "") || null,
      reservation_date: String(form.get("reservation_date") || ""),
      expires_on: String(form.get("expires_on") || ""),
      amount: Number(form.get("amount")),
      payment_status: String(form.get("payment_status") || "Pending") as ReservationPaymentStatus,
      status: String(form.get("status") || "Pending") as ReservationStatus,
    };
    try {
      if (editing) {
        await updateReservation(editing.id, payload);
      } else {
        await createReservation({
          ...payload,
          status: payload.status as "Pending" | "Reserved" | "Payment Pending" | "Confirmed",
        });
      }
      setFormOpen(false);
      setEditing(null);
      setDraft(null);
      onChanged();
      const refreshed = await refresh();
      setNotice(refreshed
        ? editing ? "Reservation updated." : "Property reservation created."
        : "Reservation saved, but the latest list could not be loaded.");
      window.setTimeout(() => setNotice(""), 3000);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save reservation.");
    } finally {
      setSaving(false);
    }
  };
  const changeStatus = async (reservation: CrmReservation, status: ReservationStatus) => {
    try {
      await updateReservation(reservation.id, { status });
      onChanged();
      const refreshed = await refresh();
      setNotice(refreshed
        ? `Reservation ${status.toLowerCase()}.`
        : "Reservation updated, but the latest list could not be loaded.");
      window.setTimeout(() => setNotice(""), 3000);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to update reservation.");
    }
  };
  const generateTelegramLink = async () => {
    if (!viewing || telegramLinkBusy) return;
    setTelegramLinkBusy(true);
    setTelegramLinkError("");
    setTelegramLink(null);
    try {
      const result = await createReservationTelegramLink(viewing.id);
      setTelegramLink({
        reservationId: viewing.id,
        link: result.link,
        expiresAt: result.expires_at,
      });
    } catch (linkError) {
      setTelegramLinkError(linkError instanceof Error ? linkError.message : "Unable to generate a Telegram link.");
    } finally {
      setTelegramLinkBusy(false);
    }
  };
  const copyTelegramLink = async () => {
    if (!telegramLink || telegramLink.reservationId !== viewing?.id) return;
    try {
      await navigator.clipboard.writeText(telegramLink.link);
      setNotice("Telegram linking link copied.");
      window.setTimeout(() => setNotice(""), 3000);
    } catch {
      setTelegramLinkError("Could not copy the link. Select and copy it manually.");
    }
  };
  const openNew = () => { setEditing(null); setDraft(null); setFormOpen(true); };
  const money = (amount: number) => new Intl.NumberFormat("en-IN", {
    style: "currency", currency: "INR", maximumFractionDigits: 0,
  }).format(amount);
  const active = (status: ReservationStatus) => ["Pending", "Reserved", "Payment Pending", "Confirmed"].includes(status);
  const statusTone = (status: ReservationStatus) => status === "Confirmed" ? "green" : status === "Cancelled" || status === "Expired" ? "rose" : "amber";

  return <div className="page">
    <PageHead eyebrow="PROPERTY RESERVATIONS" title="Property reservations" text="Manage property holds, payment progress and confirmed bookings separately from site visits." action={<Button icon="plus" onClick={openNew}>New reservation</Button>} />
    <div className="stat-strip card booking-stats">
      {[
        ["All reservations", total],
        ["Active holds", summary.active_count],
        ["Confirmed", summary.confirmed_count],
        ["Confirmed value", money(summary.confirmed_amount)],
      ].map(([label, value]) => <button key={String(label)} className={(label === "All reservations" && statusFilter === "All") || (label === "Active holds" && statusFilter === "Active") || (label === "Confirmed" && statusFilter === "Confirmed") ? "selected" : ""} onClick={() => { setStatusFilter(label === "All reservations" ? "All" : label === "Active holds" ? "Active" : label === "Confirmed" ? "Confirmed" : "All"); setPage(1); }}><span>{label}</span><b>{value}</b></button>)}
    </div>
    <div className="table-card card booking-table">
      <div className="table-tools">
        <div className="search-box"><Icon name="search" /><input placeholder="Search customer, property or phone..." value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /></div>
        <select className="booking-filter" aria-label="Filter reservations by status" value={statusFilter === "Active" ? "All" : statusFilter} onChange={(event) => { setStatusFilter(event.target.value as ReservationStatus | "All"); setPage(1); }}>
          <option value="All">All reservations</option>{(["Pending", "Reserved", "Payment Pending", "Confirmed", "Expired", "Cancelled"] as ReservationStatus[]).map((status) => <option key={status}>{status}</option>)}
        </select>
      </div>
      {loading && !hasLoaded ? <LoadingSkeleton rows={5} /> : error && !reservations.length ? <div className="booking-empty">{error}</div> :
        <div className="table-wrap"><table><thead><tr><th>Reservation ID</th><th>Property</th><th>Customer</th><th>Reservation date</th><th>Amount</th><th>Assigned employee</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {reservations.map((reservation) => <tr key={reservation.id} className="clickable-row" tabIndex={0} aria-label={`Open reservation for ${customerNameForDisplay(reservation.customer_name, leads.find((lead) => lead.id === reservation.lead_id)?.source)}`} onClick={() => { setTelegramLink(null); setTelegramLinkError(""); setViewing(reservation); }} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); setTelegramLink(null); setTelegramLinkError(""); setViewing(reservation); } }}>
            <td><button className="booking-id" onClick={(event) => { event.stopPropagation(); setTelegramLink(null); setTelegramLinkError(""); setViewing(reservation); }}>RSV-{reservation.id.replaceAll("-", "").slice(0, 12).toUpperCase()}</button></td>
            <td><div className="booking-property"><img src={reservation.property_image || stockPropertyImageForName(reservation.property_name)} alt={reservation.property_name} onError={(event) => { event.currentTarget.src = stockPropertyImageForName(reservation.property_name); }} /><div><b className="regular">{reservation.property_name}</b><span className="booking-location">{reservation.property_location || reservation.property_city}</span></div></div></td>
            <td><div className="person"><Avatar initials={customerInitials(reservation.customer_name, leads.find((lead) => lead.id === reservation.lead_id)?.source)}/><div><b><CustomerName name={reservation.customer_name} channel={leads.find((lead) => lead.id === reservation.lead_id)?.source}/></b>{reservation.customer_phone && <span>{reservation.customer_phone}</span>}</div></div></td>
            <td><b>{new Date(`${reservation.reservation_date}T12:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}</b><span className="booking-location">Expires {reservation.expires_on}</span></td>
            <td>{money(reservation.amount)}<span className="booking-location">{reservation.payment_status}</span></td><td>{reservation.assigned_to_name || "Unassigned"}</td>
            <td><Badge tone={statusTone(reservation.status)}>{reservation.status}</Badge></td>
            <td onClick={(event) => event.stopPropagation()}><div className="booking-actions"><button onClick={() => { setTelegramLink(null); setTelegramLinkError(""); setViewing(reservation); }}>History</button><button onClick={() => { setEditing(reservation); setFormOpen(true); }}>Edit</button>{active(reservation.status) && reservation.status !== "Confirmed" && <button onClick={() => void changeStatus(reservation, "Confirmed")}>Confirm</button>}{active(reservation.status) && <button className="cancel-booking" onClick={() => setCancelTarget(reservation)}>Cancel</button>}</div></td>
          </tr>)}
        </tbody></table>{!loading && !reservations.length && <EmptyState icon="deal" title={query || statusFilter !== "All" ? "No matching reservations" : "No reservations yet"} description={query || statusFilter !== "All" ? "Try another search or status filter." : "Create a reservation from a completed site visit."} actionLabel={query || statusFilter !== "All" ? "Clear filters" : "New reservation"} onAction={() => { if (query || statusFilter !== "All") { setQuery(""); setStatusFilter("All"); } else openNew(); }} />}</div>}
      {error && reservations.length > 0 && <p className="auth-error" role="alert">{error}</p>}
    </div>
    {!loading && total > pageSize && <div className="booking-pagination">
      <span>Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} reservations</span>
      <div>
        <Button secondary disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</Button>
        <span>Page {page} of {Math.max(1, Math.ceil(total / pageSize))}</span>
        <Button secondary disabled={page >= Math.ceil(total / pageSize)} onClick={() => setPage((current) => Math.min(Math.ceil(total / pageSize), current + 1))}>Next</Button>
      </div>
    </div>}
    {notice && <div className="booking-toast" role="status">{notice}</div>}
    {formOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) { setFormOpen(false); setEditing(null); setDraft(null); } }}><section className="modal booking-modal">
      <header><div><span className="eyebrow">{editing ? "UPDATE RESERVATION" : "PROPERTY RESERVATION"}</span><h2>{editing ? `Edit ${editing.customer_name}` : "Create reservation"}</h2></div><button onClick={() => { setFormOpen(false); setEditing(null); setDraft(null); }} disabled={saving} aria-label="Close"><Icon name="close" /></button></header>
      <form onSubmit={save}><div className="form-grid">
        <label>Customer / lead<select name="lead_id" required defaultValue={editing?.lead_id ?? draft?.leadId ?? ""} disabled={Boolean(editing)}><option value="" disabled>Select lead</option>{draft && !leads.some((lead) => lead.id === draft.leadId) && <option value={draft.leadId}>{draft.customerName} · {draft.customerPhone}</option>}{leads.map((lead) => <option key={lead.id} value={lead.id}>{lead.customer_name} · {lead.phone}</option>)}</select></label>
        <label>CRM property<select name="property_id" required defaultValue={editing?.property_id ?? draft?.propertyId ?? ""} disabled={Boolean(editing)}><option value="" disabled>Select property</option>{draft && !properties.some((property) => property.id === draft.propertyId) && <option value={draft.propertyId}>{draft.propertyName}</option>}{properties.filter((property) => property.availability === "Available" || property.id === editing?.property_id || property.id === draft?.propertyId).map((property) => <option key={property.id} value={property.id}>{property.name} · {property.city}</option>)}</select></label>
        <label>Linked deal<select name="deal_id" defaultValue={editing?.deal_id ?? ""}><option value="">No deal linked</option>{deals.map((deal) => <option key={deal.id} value={deal.id}>{deal.lead_name} · {deal.property_name} · {money(deal.amount)}</option>)}</select></label>
        <label>Assigned employee<select name="assigned_to" defaultValue={editing?.assigned_to ?? draft?.assignedTo ?? ""}><option value="">Unassigned</option>{draft?.assignedTo && !employees.some((person) => person.id === draft.assignedTo) && <option value={draft.assignedTo}>{draft.assignedToName}</option>}{employees.map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}</select></label>
        <label>Reservation amount (₹)<input name="amount" type="number" min="0" step="0.01" required defaultValue={editing?.amount ?? ""} /></label>
        <label>Payment status<select name="payment_status" defaultValue={editing?.payment_status ?? "Pending"}>{(["Pending", "Partially paid", "Paid", "Refunded"] as ReservationPaymentStatus[]).map((status) => <option key={status}>{status}</option>)}</select></label>
        <label>Reservation date<input name="reservation_date" type="date" required defaultValue={editing?.reservation_date ?? initialDateInKolkata()} /></label>
        <label>Expires on<input name="expires_on" type="date" required defaultValue={editing?.expires_on ?? dateAfter(initialDateInKolkata(), 7)} /></label>
        <label>Status<select name="status" defaultValue={editing?.status ?? "Pending"}>{(editing ? ["Pending", "Reserved", "Payment Pending", "Confirmed", "Expired", "Cancelled"] : ["Pending", "Reserved", "Payment Pending", "Confirmed"]).map((status) => <option key={status}>{status}</option>)}</select></label>
      </div>{error && <p className="auth-error" role="alert">{error}</p>}<footer><Button secondary onClick={() => { setFormOpen(false); setEditing(null); setDraft(null); }} disabled={saving}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving..." : editing ? "Save reservation" : "Create reservation"}</Button></footer></form>
    </section></div>}
    {viewing && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setViewing(null); }}><section className="modal booking-details">
      <header><div><span className="eyebrow">RESERVATION HISTORY</span><h2>{viewing.customer_name} · {viewing.property_name}</h2></div><button onClick={() => setViewing(null)} aria-label="Close"><Icon name="close" /></button></header>
      <div className="booking-property-preview"><img src={viewing.property_image || stockPropertyImageForName(viewing.property_name)} alt={viewing.property_name} onError={(event) => { event.currentTarget.src = stockPropertyImageForName(viewing.property_name); }}/></div>
      <div className="booking-detail-grid"><div><span>LEAD / PHONE</span><b>{viewing.customer_name} · {viewing.customer_phone}</b></div><div><span>PROPERTY</span><b>{viewing.property_name} · {viewing.property_city}</b></div><div><span>AMOUNT</span><b>{money(viewing.amount)}</b></div><div><span>PAYMENT</span><b>{viewing.payment_status}</b></div><div><span>STATUS</span><Badge tone={statusTone(viewing.status)}>{viewing.status}</Badge></div><div><span>ASSIGNED</span><b>{viewing.assigned_to_name || "Unassigned"}</b></div><div><span>TELEGRAM CONFIRMATION</span><b>{viewing.telegram_notification_status === "sent" ? "Sent" : viewing.telegram_notification_status === "not_linked" ? "Telegram not linked" : viewing.telegram_notification_status === "failed" ? `Failed${viewing.telegram_notification_error_code ? ` · ${viewing.telegram_notification_error_code}` : ""}` : viewing.telegram_notification_status === "sending" ? "Sending" : viewing.telegram_notification_status === "pending" ? "Queued" : viewing.telegram_notification_status === "cancelled" ? "Cancelled" : "Not triggered"}</b></div></div>
      {viewing.status !== "Cancelled" && viewing.status !== "Expired" && <div className="booking-history">
        <span>LINK CUSTOMER TELEGRAM</span>
        <p>Generate a one-time link and share it only through a contact method already verified for this CRM customer. It expires after 20 minutes.</p>
        <Button type="button" secondary disabled={telegramLinkBusy} onClick={() => void generateTelegramLink()}>{telegramLinkBusy ? "Generating link..." : "Generate Telegram link"}</Button>
        {telegramLink?.reservationId === viewing.id && <div><input aria-label="Telegram linking link" readOnly value={telegramLink.link} /><Button type="button" secondary onClick={() => void copyTelegramLink()}>Copy link</Button><small>Expires {new Date(telegramLink.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</small></div>}
        {telegramLinkError && <p className="auth-error" role="alert">{telegramLinkError}</p>}
      </div>}
      <div className="booking-history"><span>SAVED HISTORY</span>{viewing.history.length ? viewing.history.map((entry) => <div className="reservation-history-event" key={entry.id}><i /><div><b>{entry.event_type.replaceAll("_", " ")}</b><ReadableData value={entry.details} compact/><small>{new Date(entry.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}{entry.changed_by_name ? ` · ${entry.changed_by_name}` : ""}</small></div></div>) : <p>No history recorded yet.</p>}</div>
      <footer><Button secondary onClick={() => setViewing(null)}>Close</Button><Button onClick={() => { setEditing(viewing); setViewing(null); setFormOpen(true); }}>Edit reservation</Button></footer>
    </section></div>}
    {cancelTarget && <ConfirmDialog title={`Cancel reservation for ${cancelTarget.property_name}?`} message="The reservation status will change to Cancelled." confirmLabel="Cancel reservation" onCancel={() => setCancelTarget(null)} onConfirm={() => changeStatus(cancelTarget, "Cancelled")}/>}
  </div>;
}

function initialDateInKolkata() {
  const parts = kolkataDateParts(new Date());
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function dateAfter(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function Customers({ setPage }: { setPage: (page: Page) => void }) {
  const [customers, setCustomers] = useState<CrmCustomer[]>([]);
  const [selected, setSelected] = useState<CrmCustomer | null>(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all([
      listCustomers(query),
    ]).then(([customerResult]) => {
      if (!active) return;
      setCustomers(customerResult.customers);
      setError("");
    }).catch((issue: unknown) => {
      if (active) setError(issue instanceof Error ? issue.message : "Unable to load customer records.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [query]);
  const visible = customers.filter((customer) => {
    const name = customer.full_name.toLowerCase();
    const text = `${name} ${customer.phone || ""} ${customer.email || ""} ${customer.interested_property_name || ""}`.toLowerCase();
    return text.includes(query.toLowerCase());
  });
  return <div className="page">
    <PageHead eyebrow="CUSTOMER RECORDS" title="Customers" text="Actual customer details connected to enquiries, bookings and reservations." />
    <div className="table-card card">
      <div className="table-tools"><div className="search-box"><Icon name="search"/><input placeholder="Search customer, phone, email or property..." value={query} onChange={(event) => setQuery(event.target.value)}/></div></div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {loading ? <LoadingSkeleton rows={5} /> :
        <div className="table-wrap"><table><thead><tr><th>Customer</th><th>Contact</th><th>Property enquiry</th><th>Source</th><th>Leads</th></tr></thead><tbody>
          {visible.map((customer) => <tr key={customer.id} className="clickable-row" tabIndex={0} onClick={() => setSelected(customer)} onKeyDown={(event) => {
            if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              setSelected(customer);
            }
          }}>
            <td><div className="person"><Avatar initials={customerInitials(customer.full_name, customer.source)}/><div><b><CustomerName name={customer.full_name} channel={customer.source}/></b><span>{customer.status}</span></div></div></td>
            <td>{customer.phone && <b className="regular">{customer.phone}</b>}{customer.email && <span className="booking-location">{customer.email}</span>}</td>
            <td><b className="regular">{customer.interested_property_name || "Not linked"}</b><span className="booking-location">{customer.preferred_location || "No location requirement"}</span></td>
            <td>{customer.source}</td><td>{customer.lead_count}</td>
          </tr>)}
        </tbody></table>{visible.length === 0 && <EmptyState icon="users" title="No matching customers" description="Try a different name, phone, email or property search." actionLabel={query ? "Clear search" : undefined} onAction={() => setQuery("")} />}</div>}
    </div>
    {selected && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelected(null); }}><section className="modal lead-detail-modal">
      <header><div><span className="eyebrow">CUSTOMER DETAILS</span><h2><CustomerName name={selected.full_name} channel={selected.source}/></h2></div><button onClick={() => setSelected(null)} aria-label="Close customer details"><Icon name="close"/></button></header>
      <div className="lead-detail-grid">
        {selected.phone && <div><span>PHONE</span><b>{selected.phone}</b></div>}{selected.email && <div><span>EMAIL</span><b>{selected.email}</b></div>}
        <div><span>PROPERTY ENQUIRY</span><b>{selected.interested_property_name || "Not linked"}</b></div><div><span>SOURCE</span><b>{selected.source}</b></div>
        <div><span>BUDGET</span><b>{selected.budget === null ? "Not provided" : formatINR(selected.budget)}</b></div><div><span>LEADS</span><b>{selected.lead_count}</b></div>
      </div>
      <footer><Button secondary onClick={() => setSelected(null)}>Close</Button><Button onClick={() => setPage("Communication")}>Open communication</Button></footer>
    </section></div>}
  </div>;
}

function Leads({ openModal, reloadKey, properties, setPage, onChanged, initialLead, onInitialLeadOpened }: {
  openModal: () => void;
  reloadKey: number;
  properties: CrmProperty[];
  setPage: (page: Page) => void;
  onChanged: () => void;
  initialLead?: CrmLead | null;
  onInitialLeadOpened?: () => void;
}) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [leads, setLeads] = useState<CrmLead[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setCurrentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const [selectedLead, setSelectedLead] = useState<CrmLead | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [telegramLink, setTelegramLink] = useState<{ leadId: string; link: string; expires_at: string } | null>(null);
  const [telegramLinkBusy, setTelegramLinkBusy] = useState(false);
  const [telegramLinkError, setTelegramLinkError] = useState("");
  const pageSize = 10;

  useEffect(() => {
    if (!initialLead) return;
    setSelectedLead(initialLead);
    setEditing(false);
    onInitialLeadOpened?.();
  }, [initialLead, onInitialLeadOpened]);

  useEffect(() => {
    setLoading(true);
    listLeads({
      q: query,
      status: statusFilter || undefined,
      page,
      limit: pageSize,
    }).then((result) => {
      setLeads(result.leads);
      setTotal(result.total);
      setSelectedLead((current) => current
        ? result.leads.find((lead) => lead.id === current.id) || current
        : current);
      setError("");
    }).catch((loadError) => setError(loadError instanceof Error ? loadError.message : "Unable to load leads."))
      .finally(() => {
        setLoading(false);
        setHasLoaded(true);
      });
  }, [query, statusFilter, page, reloadKey]);

  const exportLeads = async () => {
    try {
      const firstPage = await listLeads({ q: query, status: statusFilter || undefined, page: 1, limit: 100 });
      const allLeads = [...firstPage.leads];
      const pageCount = Math.ceil(firstPage.total / 100);
      for (let exportPage = 2; exportPage <= pageCount; exportPage += 1) {
        const result = await listLeads({ q: query, status: statusFilter || undefined, page: exportPage, limit: 100 });
        allLeads.push(...result.leads);
      }
      const csv = ["Name,Phone,Email,Property,Budget,Source,Status", ...allLeads.map((lead) => [
        lead.customer_name, lead.phone, lead.email || "", lead.property_name || "",
        lead.budget === null ? "" : String(lead.budget), lead.source, lead.status,
      ].map((value) => `"${String(value).replaceAll('"', '""')}"`).join(","))].join("\r\n");
      const link = document.createElement("a");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      link.href = url;
      link.download = "shinecorex-leads.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : "Unable to export leads.");
    }
  };

  const updateStatus = async (lead: CrmLead, status: string) => {
    try {
      const updated = await updateLead(lead.id, { status });
      setLeads((current) => current.map((item) => item.id === lead.id ? updated : item));
      setSelectedLead((current) => current?.id === lead.id ? updated : current);
      setError("");
      onChanged();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Unable to update lead status.");
    }
  };

  const saveLead = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedLead) return;
    setSaving(true);
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) || "").trim();
    try {
      const budget = text("budget");
      const updated = await updateLead(selectedLead.id, {
        customer_name: text("customer_name"),
        phone: text("phone"),
        email: text("email"),
        property_id: text("property_id") || null,
        source: text("source"),
        status: text("status"),
        budget: budget ? Number(budget) : null,
        notes: text("notes"),
      });
      setLeads((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSelectedLead(updated);
      setEditing(false);
      setError("");
      onChanged();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save lead.");
    } finally {
      setSaving(false);
    }
  };

  const generateLeadTelegramLink = async () => {
    if (!selectedLead) return;
    setTelegramLinkBusy(true);
    setTelegramLinkError("");
    try {
      const result = await createLeadTelegramLink(selectedLead.id);
      setTelegramLink({ leadId: selectedLead.id, ...result });
    } catch (linkError) {
      setTelegramLinkError(linkError instanceof Error ? linkError.message : "Unable to generate a Telegram link.");
    } finally {
      setTelegramLinkBusy(false);
    }
  };
  const copyLeadTelegramLink = async () => {
    if (!telegramLink || telegramLink.leadId !== selectedLead?.id) return;
    try {
      await navigator.clipboard.writeText(telegramLink.link);
    } catch {
      setTelegramLinkError("Could not copy the link. Select and copy it manually.");
    }
  };

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const statuses = ["New", "Contacted", "Qualified", "Site Visit Scheduled", "Site Visit", "Negotiation", "Booked", "Closed Won", "Converted", "Lost"];
  const lifecycleLabel = (lead: CrmLead) => {
    if (lead.status === "Converted" || lead.status === "Closed Won" || ["Won", "Closed Won"].includes(lead.booked_deal_status || "")) return "Converted / Won";
    if (["Pending", "Reserved", "Payment Pending", "Confirmed"].includes(lead.property_reservation_status || "")) return "Property Booked";
    if (lead.booked_deal_id) return "Property Booked";
    if (lead.status === "Booked" && !lead.property_reservation_id) return "Property Booked";
    if (lead.property_reservation_status === "Cancelled" || lead.property_reservation_status === "Expired") {
      return `Reservation ${lead.property_reservation_status}`;
    }
    if (lead.site_visit_status && !["Cancelled", "Completed"].includes(lead.site_visit_status)) return "Site Visit Scheduled";
    if (lead.site_visit_status === "Completed") return "Site Visit Completed";
    if (lead.status === "Site Visit Scheduled" || lead.status === "Site Visit") return "Site Visit Scheduled";
    if (["New", "Contacted", "Qualified"].includes(lead.status)) return "New Lead";
    return lead.status;
  };
  return <div className="page reference-leads">
    <PageHead eyebrow="SALES WORKSPACE" title="Leads" text="Qualify enquiries, manage ownership and plan follow-up." action={<><Button secondary icon="download" onClick={() => void exportLeads()}>Export</Button><Button icon="plus" onClick={openModal}>New lead</Button></>} />
    <div className="reference-lead-stats">
      <div className="card"><span className="reference-stat-icon"><Icon name="users"/></span><div><span>Total leads</span><b>{total}</b><small>{total === 1 ? "All enquiries" : "All enquiries"}</small></div></div>
      <div className="card"><span className="reference-stat-icon green"><Icon name="check"/></span><div><span>Qualified on this page</span><b>{leads.filter((lead) => lead.status === "Qualified").length}</b><small>Current results</small></div></div>
      <div className="card"><span className="reference-stat-icon violet"><Icon name="chart"/></span><div><span>Booked on this page</span><b>{leads.filter((lead) => lifecycleLabel(lead) === "Property Booked").length}</b><small>Active reservation records</small></div></div>
    </div>
    <div className="reference-lead-tabs"><button className="active">All leads <span>{total}</span></button></div>
    <div className="table-card card">
      <div className="table-tools">
        <div className="search-box"><Icon name="search" /><input placeholder="Search leads, properties..." value={query} onChange={(event) => { setQuery(event.target.value); setCurrentPage(1); }} /></div>
        <div>
          <select className="booking-filter" aria-label="Filter leads by status" value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setCurrentPage(1); }}>
            <option value="">All statuses</option>{statuses.map((status) => <option key={status}>{status}</option>)}
          </select>
        </div>
      </div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>Lead</th><th>Interested property</th><th>Budget</th><th>Contact</th><th>Assigned employee</th><th>Booking / reservation</th><th>Status</th><th>Source</th></tr></thead>
          <tbody>{leads.map((lead) => <tr
            key={lead.id}
            className="clickable-row"
            tabIndex={0}
            aria-label={`Open lead ${customerNameForDisplay(lead.customer_name, lead.source)}`}
            onClick={() => { setSelectedLead(lead); setEditing(false); }}
            onKeyDown={(event) => {
              if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                setSelectedLead(lead);
                setEditing(false);
              }
            }}
          >
            <td><div className="person"><Avatar initials={customerInitials(lead.customer_name, lead.source)} /><div><b><CustomerName name={lead.customer_name} channel={lead.source}/></b>{(lead.email || lead.phone) && <span>{lead.email || lead.phone}</span>}</div></div></td>
            <td><b className="regular">{lead.property_name || "Not linked"}</b><span className="booking-location">{[lead.property_type, lead.property_location, lead.property_city].filter(Boolean).join(" · ") || "No property details"}</span><span className="booking-location">{lead.property_price === null || lead.property_price === undefined ? "Price not available" : formatINR(lead.property_price)}</span></td>
            <td>{lead.budget === null ? "—" : formatINR(lead.budget)}</td>
            <td>{lead.phone}</td>
            <td>{lead.assigned_to_name || "Unassigned"}</td>
            <td>{lead.property_reservation_reference
              ? <><b>{lead.property_reservation_reference}</b><span className="booking-location">{lead.reserved_property_name || "Property reservation"} · {lead.property_reservation_status}</span></>
              : lead.booked_deal_id
                ? <><b>Deal booking</b><span className="booking-location">{lead.booked_deal_property_name || "Property"} · {lead.booked_deal_status}</span></>
              : lead.site_visit_reference
                ? <><b>{lead.site_visit_reference}</b><span className="booking-location">{lead.site_visit_status}{lead.site_visit_starts_at ? ` · ${new Date(lead.site_visit_starts_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}` : ""}</span></>
                : "No booking yet"}</td>
            <td onClick={(event) => event.stopPropagation()}>
              <select aria-label={`Change ${lead.customer_name} status`} value={lead.status} onChange={(event) => void updateStatus(lead, event.target.value)}>
                {statuses.map((status) => <option key={status}>{status}</option>)}
              </select>
            </td>
            <td>{lead.source}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {loading && !hasLoaded && <LoadingSkeleton rows={5} />}
      {!loading && hasLoaded && leads.length === 0 && <EmptyState icon="users" title={query || statusFilter ? "No matching leads" : "No leads yet"} description={query || statusFilter ? "Try another search or clear the status filter." : "Create a lead to start tracking a customer enquiry."} actionLabel={query || statusFilter ? "Clear filters" : "Add lead"} onAction={() => { if (query || statusFilter) { setQuery(""); setStatusFilter(""); } else openModal(); }} />}
      <div className="pagination">
        <span>Showing {leads.length ? (page - 1) * pageSize + 1 : 0}–{Math.min(page * pageSize, total)} of {total} CRM leads</span>
        <div>
          <button disabled={page <= 1} onClick={() => setCurrentPage((current) => Math.max(1, current - 1))}>Previous</button>
          <span>Page {page} of {pageCount}</span>
          <button disabled={page >= pageCount} onClick={() => setCurrentPage((current) => Math.min(pageCount, current + 1))}>Next</button>
        </div>
      </div>
    </div>
    {selectedLead && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) { setSelectedLead(null); setEditing(false); } }}>
      <section className="modal lead-detail-modal" role="dialog" aria-modal="true" aria-labelledby="lead-details-title">
        <header><div><span className="eyebrow">{editing ? "EDIT CRM LEAD" : "LEAD DETAILS"}</span><h2 id="lead-details-title">{editing ? "Update lead" : <CustomerName name={selectedLead.customer_name} channel={selectedLead.source}/>}</h2></div><button onClick={() => { setSelectedLead(null); setEditing(false); }} aria-label="Close lead details"><Icon name="close" /></button></header>
        {editing ? <form onSubmit={saveLead}>
          <div className="form-grid">
            <label>Full name<input name="customer_name" required minLength={2} defaultValue={selectedLead.customer_name} /></label>
            <label>Phone<input name="phone" required defaultValue={selectedLead.phone} /></label>
            <label>Email<input name="email" type="email" defaultValue={selectedLead.email || ""} /></label>
            <label>Interested property<select name="property_id" defaultValue={selectedLead.property_id || ""}><option value="">Not linked</option>{properties.map((property) => <option value={property.id} key={property.id}>{property.name} · {property.city}</option>)}</select></label>
            <label>Budget (₹)<input name="budget" type="number" min="0" defaultValue={selectedLead.budget ?? ""} /></label>
            <label>Lead source<input name="source" required minLength={2} defaultValue={selectedLead.source} /></label>
            <label>Status<select name="status" defaultValue={selectedLead.status}>{statuses.map((status) => <option key={status}>{status}</option>)}</select></label>
            <label className="full">Notes<textarea name="notes" defaultValue={selectedLead.notes} /></label>
          </div>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <footer><Button secondary onClick={() => setEditing(false)}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving..." : "Save changes"}</Button></footer>
        </form> : <>
          <div className="lead-detail-grid">
            <div><span>CONTACT</span><b>{[selectedLead.phone, selectedLead.email].filter(Boolean).join(" · ") || "Not provided"}</b></div>
            <div><span>PROPERTY</span><b>{selectedLead.property_name || "Not linked"}</b></div>
            <div><span>VISIT</span><b>{selectedLead.site_visit_starts_at ? `${new Date(selectedLead.site_visit_starts_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST${selectedLead.site_visit_status ? ` · ${selectedLead.site_visit_status}` : ""}` : selectedLead.site_visit_status || "Not scheduled"}</b></div>
            <div><span>STATUS</span><b>{selectedLead.status}</b></div>
            <div><span>ASSIGNED EMPLOYEE</span><b>{selectedLead.assigned_to_name || "Unassigned"}</b></div>
          </div>
          <div className="site-visit-alert-settings">
            <Button type="button" secondary disabled={telegramLinkBusy} onClick={() => void generateLeadTelegramLink()}>
              {telegramLinkBusy ? "Generating link..." : "Send Telegram link"}
            </Button>
            {telegramLink?.leadId === selectedLead.id && <Button type="button" secondary onClick={() => void copyLeadTelegramLink()}>Copy Telegram link</Button>}
            {telegramLinkError && <p className="auth-error" role="alert">{telegramLinkError}</p>}
          </div>
          <footer>
            <Button secondary onClick={() => setPage("Communication")}>Open communication inbox</Button>
            <Button onClick={() => setEditing(true)}>Edit lead</Button>
          </footer>
        </>}
      </section>
    </div>}
  </div>;
}

function PropertyImage({ property, src, alt, className = "" }: {
  property: CrmProperty;
  src: string;
  alt: string;
  className?: string;
}) {
  const [currentSrc, setCurrentSrc] = useState(src);
  const stockFallback = stockPropertyImage(property);
  useEffect(() => setCurrentSrc(src), [src]);
  const handleError = () => {
    if (currentSrc !== stockFallback) setCurrentSrc(stockFallback);
    else if (currentSrc !== "/property-fallback.svg") setCurrentSrc("/property-fallback.svg");
    else setCurrentSrc("");
  };
  return currentSrc
    ? <img className={className} src={currentSrc} alt={alt} loading="lazy" onError={handleError} />
    : <div className={`property-image-fallback ${className}`} role="img" aria-label="Property photo unavailable"><Icon name="building" size={28}/><span>Property photo unavailable</span></div>;
}

function Properties({ openModal, onEditProperty, reloadKey, canManage, initialProperty, onInitialPropertyOpened }: {
  openModal: () => void;
  onEditProperty: (property: CrmProperty) => void;
  reloadKey: number;
  canManage: boolean;
  initialProperty?: CrmProperty | null;
  onInitialPropertyOpened?: () => void;
}) {
  const [grid, setGrid] = useState(true);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("All statuses");
  const [properties, setProperties] = useState<CrmProperty[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [localReload, setLocalReload] = useState(0);
  const [viewing, setViewing] = useState<CrmProperty | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [galleryIndex, setGalleryIndex] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<CrmProperty | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  useEffect(() => {
    setLoading(true);
    listProperties(query).then((result) => {
      setProperties(result.properties);
      setError("");
    }).catch((loadError) => setError(loadError instanceof Error ? loadError.message : "Unable to load properties."))
      .finally(() => {
        setLoading(false);
        setHasLoaded(true);
      });
  }, [query, reloadKey, localReload]);
  useEffect(() => {
    if (!viewing) return undefined;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !deleteTarget) setViewing(null);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [viewing, deleteTarget]);
  const visible = properties.filter((property) => statusFilter === "All statuses" || property.availability === statusFilter);
  const statusTone = (status: string) => status === "Available" ? "green" : status === "Sold" ? "rose" : status === "Pending" ? "amber" : "violet";
  const imageFor = (property: CrmProperty) => property.images[0] || stockPropertyImage(property);
  const confirmDelete = (property: CrmProperty) => {
    setDeleteError("");
    setDeleteTarget(property);
  };
  const showDetails = async (property: CrmProperty) => {
    setViewing(property);
    setGalleryIndex(0);
    setDetailLoading(true);
    setDetailError("");
    try {
      setViewing(await getPropertyById(property.id));
    } catch (loadError) {
      setDetailError(loadError instanceof Error ? loadError.message : "Unable to load property details.");
    } finally {
      setDetailLoading(false);
    }
  };
  useEffect(() => {
    if (!initialProperty) return;
    void showDetails(initialProperty);
    onInitialPropertyOpened?.();
  }, [initialProperty, onInitialPropertyOpened]);
  const archiveProperty = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await apiRequest(`/properties/${encodeURIComponent(deleteTarget.id)}`, { method: "DELETE" });
      setNotice(`${deleteTarget.name} was removed from active inventory.`);
      setDeleteTarget(null);
      setViewing(null);
      setLocalReload((value) => value + 1);
      window.setTimeout(() => setNotice(""), 3500);
    } catch (issue) {
      setDeleteError(issue instanceof Error ? issue.message : "Unable to delete property.");
    } finally {
      setDeleting(false);
    }
  };
  const editViewing = () => {
    if (!viewing) return;
    const property = viewing;
    setViewing(null);
    onEditProperty(property);
  };
  const gallery = viewing?.images.length ? viewing.images : viewing ? [stockPropertyImage(viewing)] : [];
  const parking = viewing?.amenities.some((amenity) => /parking/i.test(amenity));
  return <div className="page">
    <PageHead eyebrow="PORTFOLIO" title="Property inventory" text="Manage every listing from launch to close." action={canManage ? <Button icon="plus" onClick={openModal}>Add property</Button> : undefined}/>
    <div className="toolbar card"><div className="search-box"><Icon name="search"/><input placeholder="Search by name, location or ID" value={query} onChange={(event) => setQuery(event.target.value)} /></div><div className="toolbar-actions"><select className="booking-filter" aria-label="Filter properties by status" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>{["All statuses", "Available", "Reserved", "Pending", "Sold"].map((status) => <option key={status}>{status}</option>)}</select><div className="view-toggle"><button className={grid?"active":""} onClick={()=>setGrid(true)} aria-label="Grid view"><Icon name="grid"/></button><button className={!grid?"active":""} onClick={()=>setGrid(false)} aria-label="List view"><Icon name="menu"/></button></div></div></div>
    {error && <p className="auth-error" role="alert">{error}</p>}
    {notice && <div className="booking-toast" role="status">{notice}</div>}
    {loading && !hasLoaded ? <LoadingSkeleton rows={4} /> : visible.length ? grid ? <div className="property-grid">{visible.map((property)=><article className="property-card card" key={property.id}>
      <div className="property-image"><PropertyImage property={property} src={imageFor(property)} alt={property.name}/><Badge tone={statusTone(property.availability)}>{property.availability}</Badge><span className="property-photo-count">{property.images.length ? `${property.images.length} photo${property.images.length === 1 ? "" : "s"}` : "Stock photo"}</span></div>
      <div className="property-body"><small>{property.property_code || property.id} · {property.property_type}</small><h3>{property.name} {property.is_demo && <Badge tone="amber">Demo</Badge>}</h3><p><Icon name="pin" size={14}/>{property.location}, {property.city}</p><b>{formatINR(property.price)}</b><div>{[property.bedrooms === null ? null : `${property.bedrooms} beds`, property.bathrooms === null ? null : `${property.bathrooms} baths`, property.square_feet === null ? null : `${property.square_feet} sq ft`].filter(Boolean).join(" · ") || "Specifications not provided"}</div><div className="property-amenities">{property.amenities.map((amenity) => <span key={amenity}>{amenity}</span>)}</div></div>
      <footer><span>{property.furnishing}</span><div className="property-card-actions"><button onClick={() => void showDetails(property)}>View details <Icon name="arrow" size={14}/></button>{canManage && <><button onClick={() => onEditProperty(property)}>Edit</button><button className="property-delete-action" onClick={() => confirmDelete(property)}>Delete</button></>}</div></footer>
    </article>)}</div> :
      <div className="table-card card"><div className="table-wrap"><table><thead><tr><th>Property</th><th>Type</th><th>Location</th><th>Price</th><th>Status</th><th>Actions</th></tr></thead><tbody>{visible.map((property)=><tr key={property.id} className="clickable-row" tabIndex={0} aria-label={`Open property ${property.name}`} onClick={() => void showDetails(property)} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); void showDetails(property); } }}><td><div className="property-table-name"><PropertyImage property={property} src={imageFor(property)} alt=""/><div><b>{property.name}</b><span>{property.property_code || property.id}{property.is_demo && <Badge tone="amber">Demo</Badge>}</span></div></div></td><td>{property.property_type}</td><td>{property.location}, {property.city}</td><td><b>{formatINR(property.price)}</b></td><td><Badge tone={statusTone(property.availability)}>{property.availability}</Badge></td><td onClick={(event) => event.stopPropagation()}><div className="booking-actions"><button onClick={() => void showDetails(property)}>View details</button>{canManage && <><button onClick={() => onEditProperty(property)}>Edit</button><button className="cancel-booking" onClick={() => confirmDelete(property)}>Delete</button></>}</div></td></tr>)}</tbody></table></div></div> : <EmptyState icon="building" title={query || statusFilter !== "All statuses" ? "No matching properties" : "No properties yet"} description={query || statusFilter !== "All statuses" ? "Try another search or clear the status filter." : "Add a property to start building your inventory."} actionLabel={query || statusFilter !== "All statuses" ? "Clear filters" : canManage ? "Add property" : undefined} onAction={() => { if (query || statusFilter !== "All statuses") { setQuery(""); setStatusFilter("All statuses"); } else openModal(); }} />}
    {viewing && <div className="modal-backdrop property-details-backdrop">
      <section className="modal property-details-modal" role="dialog" aria-modal="true" aria-labelledby="property-details-title">
        <header><div><span className="eyebrow">PROPERTY OVERVIEW · {viewing.property_code || viewing.id}</span><h2 id="property-details-title">{viewing.name}</h2></div><button onClick={() => setViewing(null)} aria-label="Close property details"><Icon name="close"/></button></header>
        {detailLoading ? <LoadingSkeleton rows={3} /> : detailError ? <p className="auth-error" role="alert">{detailError}</p> : <div className="property-details-layout">
          <div className="property-details-gallery"><PropertyImage property={viewing} src={gallery[galleryIndex] || imageFor(viewing)} alt={viewing.name} className="property-details-main-image"/>
            {gallery.length > 1 && <div className="property-gallery-thumbnails">{gallery.map((image, index) => <button key={`${image}-${index}`} className={index === galleryIndex ? "active" : ""} onClick={() => setGalleryIndex(index)} aria-label={`Show property photo ${index + 1}`}><PropertyImage property={viewing} src={image} alt=""/></button>)}</div>}
          </div>
          <div className="property-details-content"><div className="property-detail-price">{formatINR(viewing.price)} <span>{viewing.transaction_type === "rent" ? "per month" : "for sale"}</span></div>
            <p className="property-detail-location"><Icon name="pin" size={15}/>{viewing.location}, {viewing.city}</p>
            <div className="property-detail-badges"><Badge tone={statusTone(viewing.availability)}>{viewing.availability}</Badge><Badge tone="blue">{viewing.property_type}</Badge></div>
            <div className="property-detail-specs">{[
              viewing.bhk === null ? null : ["BHK", `${viewing.bhk} BHK`],
              viewing.bedrooms === null ? null : ["Bedrooms", String(viewing.bedrooms)],
              viewing.bathrooms === null ? null : ["Bathrooms", String(viewing.bathrooms)],
              viewing.square_feet === null ? null : ["Area", `${viewing.square_feet.toLocaleString("en-IN")} sq ft`],
              viewing.furnishing ? ["Furnishing", viewing.furnishing] : null,
              parking ? ["Parking", "Available"] : null,
            ].filter((item): item is [string, string] => item !== null).map(([label, value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div>
            {viewing.full_address && <div className="property-detail-block"><h3>Address</h3><p>{viewing.full_address}</p></div>}
            <div className="property-detail-block"><h3>Description</h3><ReadableData value={viewing.description} emptyText="No description provided."/></div>
            {viewing.amenities.length > 0 && <div className="property-detail-block"><h3>Amenities</h3><div className="property-detail-amenities">{viewing.amenities.map((amenity) => <span key={amenity}>{amenity}</span>)}</div></div>}
            {(viewing.created_at || viewing.updated_at) && <div className="property-detail-dates">{viewing.created_at && <span>Created {new Date(viewing.created_at).toLocaleDateString("en-IN", { dateStyle: "medium" })}</span>}{viewing.updated_at && <span>Updated {new Date(viewing.updated_at).toLocaleDateString("en-IN", { dateStyle: "medium" })}</span>}</div>}
          </div>
        </div>}
        <footer className="property-details-actions">{canManage && <><Button secondary onClick={editViewing}>Edit property</Button><Button className="danger-button" onClick={() => confirmDelete(viewing)}>Delete property</Button></>}<Button onClick={() => setViewing(null)}>Close</Button></footer>
      </section>
    </div>}
    {deleteTarget && <div className="modal-backdrop property-confirm-backdrop">
      <section className="modal property-confirm-modal" role="alertdialog" aria-modal="true" aria-labelledby="property-delete-title">
        <header><div><span className="eyebrow">REMOVE FROM INVENTORY</span><h2 id="property-delete-title">Delete {deleteTarget.name}?</h2></div><button disabled={deleting} onClick={() => setDeleteTarget(null)} aria-label="Close confirmation"><Icon name="close"/></button></header>
        <p>This property will be archived from active inventory. Existing records remain unchanged.</p>
        {deleteError && <p className="auth-error" role="alert">{deleteError}</p>}
        <footer><Button secondary disabled={deleting} onClick={() => setDeleteTarget(null)}>Cancel</Button><Button className="danger-button" disabled={deleting} onClick={() => void archiveProperty()}>{deleting ? "Deleting..." : "Delete property"}</Button></footer>
      </section>
    </div>}
  </div>;
}

const STOCK_PROPERTY_IMAGES = [
  "https://images.unsplash.com/photo-1600596542815-ffad4c1539a9?auto=format&fit=crop&w=1200&q=80",
  "https://images.unsplash.com/photo-1600607687939-ce8a6c25118c?auto=format&fit=crop&w=1200&q=80",
  "https://images.unsplash.com/photo-1600585154340-be6161a56a0c?auto=format&fit=crop&w=1200&q=80",
  "https://images.unsplash.com/photo-1600607687920-4e2a09cf159d?auto=format&fit=crop&w=1200&q=80",
];

function stockPropertyImage(property: CrmProperty) {
  const key = `${property.id}${property.property_type}${property.location}${property.city}`;
  const index = Array.from(key).reduce((total, character) => total + character.charCodeAt(0), 0);
  return STOCK_PROPERTY_IMAGES[index % STOCK_PROPERTY_IMAGES.length];
}

function stockPropertyImageForName(propertyName: string, propertyType = "") {
  const key = `${propertyName}${propertyType}`;
  const index = Array.from(key).reduce((total, character) => total + character.charCodeAt(0), 0);
  return STOCK_PROPERTY_IMAGES[index % STOCK_PROPERTY_IMAGES.length];
}

const dealStageOptions: DealStage[] = [
  "New", "Qualified", "Site Visit", "Proposal", "Negotiation", "Booked", "Won", "Lost",
];

const dealLanes: { key: string; label: string; tone: string; stages: DealStage[] }[] = [
  { key: "new", label: "New opportunities", tone: "blue", stages: ["New", "Qualified"] },
  { key: "visit", label: "Site visit", tone: "violet", stages: ["Site Visit"] },
  { key: "proposal", label: "Proposal", tone: "amber", stages: ["Proposal", "Booked"] },
  { key: "negotiation", label: "Negotiation", tone: "rose", stages: ["Negotiation"] },
  { key: "won", label: "Won", tone: "green", stages: ["Won"] },
  { key: "lost", label: "Lost", tone: "slate", stages: ["Lost"] },
];

function dealStageTone(stage: DealStage) {
  if (stage === "Won" || stage === "Closed Won") return "green";
  if (stage === "Lost") return "rose";
  if (stage === "Site Visit") return "violet";
  if (stage === "Proposal" || stage === "Booked") return "amber";
  return "blue";
}

function dealDateLabel(value: string | null | undefined) {
  if (!value) return "Not set";
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function Deals({ properties, reloadKey, onChanged, canManage }: {
  properties: CrmProperty[];
  reloadKey: number;
  onChanged: () => void;
  canManage: boolean;
}) {
  const [deals, setDeals] = useState<CrmDeal[]>([]);
  const [summary, setSummary] = useState<DealSummary>({
    negotiation_count: 0, booked_count: 0, closed_won_count: 0, lost_count: 0,
    open_count: 0, pipeline_value: 0, closed_won_value: 0, average_amount: 0,
    expected_revenue: 0, stage_counts: {}, stage_values: {},
  });
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [stageFilter, setStageFilter] = useState<DealStage | "">("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [expectedFrom, setExpectedFrom] = useState("");
  const [expectedTo, setExpectedTo] = useState("");
  const [sortBy, setSortBy] = useState<"created_at" | "amount">("created_at");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [view, setView] = useState<"board" | "list">("board");
  const [leads, setLeads] = useState<CrmLead[]>([]);
  const [employees, setEmployees] = useState<CrmEmployee[]>([]);
  const [leadQuery, setLeadQuery] = useState("");
  const [leadTotal, setLeadTotal] = useState(0);
  const [selectedDeal, setSelectedDeal] = useState<CrmDeal | null>(null);
  const [detailDeal, setDetailDeal] = useState<CrmDeal | null>(null);
  const [dealActivity, setDealActivity] = useState<CrmActivity[]>([]);
  const [activityError, setActivityError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<CrmDeal | null>(null);
  const [recordMode, setRecordMode] = useState<"existing" | "manual">("existing");
  const [selectedLeadId, setSelectedLeadId] = useState("");
  const [selectedPropertyId, setSelectedPropertyId] = useState("");
  const [stageDraft, setStageDraft] = useState<DealStage>("New");
  const [amountDraft, setAmountDraft] = useState("");
  const [draggedDealId, setDraggedDealId] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pageSize = 50;
  const crmProperties = properties.filter((property) => !property.is_demo);
  const openLeads = leads.filter((lead) => !["Lost", "Closed Won", "Won", "Converted"].includes(lead.status));
  const selectedLead = openLeads.find((lead) => lead.id === selectedLeadId);
  const selectedProperty = crmProperties.find((property) => property.id === selectedPropertyId);

  useEffect(() => {
    let active = true;
    setLoading(true);
    listDeals({
      q: query.trim() || undefined,
      stage: stageFilter || undefined,
      assigned_to: ownerFilter || undefined,
      expected_from: expectedFrom || undefined,
      expected_to: expectedTo || undefined,
      sort_by: sortBy,
      sort_order: sortOrder,
      page,
      limit: pageSize,
    }).then((result) => {
      if (!active) return;
      setDeals(result.deals);
      setTotal(result.total);
      setSummary(result.summary);
      setError("");
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load deals.");
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [query, stageFilter, ownerFilter, expectedFrom, expectedTo, sortBy, sortOrder, page, reloadKey]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      listLeads({ q: leadQuery.trim() || undefined, page: 1, limit: 100 }).then((result) => {
        if (!active) return;
        setLeads(result.leads);
        setLeadTotal(result.total);
      }).catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load leads for deal creation.");
      });
    }, 200);
    return () => { active = false; window.clearTimeout(timer); };
  }, [leadQuery, reloadKey]);

  useEffect(() => {
    let active = true;
    listEmployees().then((result) => {
      if (active) setEmployees(result.users);
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load employees.");
    });
    return () => { active = false; };
  }, [reloadKey]);

  useEffect(() => {
    if (!detailDeal) {
      setDealActivity([]);
      setActivityError("");
      return undefined;
    }
    let active = true;
    listDealActivity(detailDeal.id).then((result) => {
      if (active) setDealActivity(result.activities);
    }).catch((loadError: unknown) => {
      if (active) setActivityError(loadError instanceof Error ? loadError.message : "Unable to load deal history.");
    });
    return () => { active = false; };
  }, [detailDeal?.id]);

  const exportDeals = async () => {
    try {
      const filters = {
        q: query.trim() || undefined,
        stage: stageFilter || undefined,
        assigned_to: ownerFilter || undefined,
        expected_from: expectedFrom || undefined,
        expected_to: expectedTo || undefined,
        sort_by: sortBy,
        sort_order: sortOrder,
      };
      const firstPage = await listDeals({ ...filters, page: 1, limit: 100 });
      const rows = [...firstPage.deals];
      const pageCount = Math.ceil(firstPage.total / 100);
      for (let exportPage = 2; exportPage <= pageCount; exportPage += 1) {
        const result = await listDeals({ ...filters, page: exportPage, limit: 100 });
        rows.push(...result.deals);
      }
      const csv = ["Deal ID,Customer,Phone,Property,Location,Amount,Stage,Expected Close", ...rows.map((deal) => [
        deal.id, deal.lead_name, deal.lead_phone, deal.property_name, deal.property_location || deal.property_city,
        String(deal.amount), deal.stage, deal.expected_close_date || "",
      ].map((value) => `"${String(value).replaceAll('"', '""')}"`).join(","))].join("\r\n");
      const link = document.createElement("a");
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      link.href = url;
      link.download = "shinecorex-deals.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : "Unable to export deals.");
    }
  };

  const submitDeal = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const amount = Number(amountDraft);
    if (!Number.isFinite(amount) || amount < 0) {
      setError("Enter a valid deal amount.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const common = {
        amount,
        stage: stageDraft,
        assigned_to: String(form.get("assigned_to") || "") || null,
        expected_close_date: String(form.get("expected_close_date") || "") || null,
        notes: String(form.get("notes") || "").trim(),
      };
      if (selectedDeal) {
        const changes = {
          ...common,
          ...(!selectedDeal.lead_id ? {
            customer_name: String(form.get("customer_name") || "").trim(),
            customer_phone: String(form.get("customer_phone") || "").trim(),
            customer_email: String(form.get("customer_email") || "").trim() || null,
          } : {}),
          ...(!selectedDeal.property_id ? {
            property_name: String(form.get("property_name") || "").trim(),
            property_location: String(form.get("property_location") || "").trim(),
            property_city: String(form.get("property_city") || "").trim(),
            property_price: String(form.get("property_price") || "") ? Number(form.get("property_price")) : null,
          } : {}),
        };
        const updated = await updateDeal(selectedDeal.id, changes);
        setDeals((current) => current.map((deal) => deal.id === updated.id ? updated : deal));
      } else if (recordMode === "existing") {
        if (!selectedLeadId || !selectedPropertyId) throw new Error("Select both an existing lead and CRM property.");
        const created = await createDeal({ ...common, lead_id: selectedLeadId, property_id: selectedPropertyId });
        setDeals((current) => [created, ...current].slice(0, pageSize));
        setPage(1);
      } else {
        const created = await createDeal({
          ...common,
          customer_name: String(form.get("customer_name") || "").trim(),
          customer_phone: String(form.get("customer_phone") || "").trim(),
          customer_email: String(form.get("customer_email") || "").trim() || null,
          property_name: String(form.get("property_name") || "").trim(),
          property_location: String(form.get("property_location") || "").trim(),
          property_city: String(form.get("property_city") || "").trim(),
          property_price: String(form.get("property_price") || "") ? Number(form.get("property_price")) : null,
        });
        setDeals((current) => [created, ...current].slice(0, pageSize));
        setPage(1);
      }
      setFormOpen(false);
      setSelectedDeal(null);
      setNotice("Deal saved to the CRM.");
      window.setTimeout(() => setNotice(""), 3500);
      onChanged();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save deal.");
    } finally {
      setSaving(false);
    }
  };

  const changeStage = async (deal: CrmDeal, stage: DealStage) => {
    if (deal.stage === stage) return;
    try {
      const updated = await updateDeal(deal.id, { stage });
      setDeals((current) => current.map((item) => item.id === updated.id ? updated : item));
      setError("");
      onChanged();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Unable to update deal stage.");
    }
  };

  const archiveSelectedDeal = async () => {
    if (!deleteTarget || !canManage) return;
    setSaving(true);
    try {
      await deleteDeal(deleteTarget.id);
      setDeals((current) => current.filter((deal) => deal.id !== deleteTarget.id));
      setDeleteTarget(null);
      setNotice("Deal archived. Its history and linked CRM records are preserved.");
      window.setTimeout(() => setNotice(""), 4000);
      onChanged();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Unable to archive deal.");
    } finally {
      setSaving(false);
    }
  };
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const countForLane = (stages: DealStage[]) => stages.reduce((sum, stage) => sum + Number(summary.stage_counts[stage] || 0), 0);
  const valueForLane = (stages: DealStage[]) => stages.reduce((sum, stage) => sum + Number(summary.stage_values[stage] || 0), 0);
  const openNewDeal = (stage: DealStage = "New") => {
    setSelectedDeal(null);
    setRecordMode("existing");
    setSelectedLeadId("");
    setSelectedPropertyId("");
    setLeadQuery("");
    setStageDraft(stage);
    setAmountDraft("");
    setFormOpen(true);
  };
  const openEditDeal = (deal: CrmDeal) => {
    setSelectedDeal(deal);
    setRecordMode(deal.lead_id && deal.property_id ? "existing" : "manual");
    setStageDraft(deal.stage);
    setAmountDraft(String(deal.amount));
    setFormOpen(true);
  };
  const resetFilters = () => {
    setQuery("");
    setStageFilter("");
    setOwnerFilter("");
    setExpectedFrom("");
    setExpectedTo("");
    setPage(1);
  };
  const setSort = (value: string) => {
    const [field, direction] = value.split("_");
    setSortBy(field === "amount" ? "amount" : "created_at");
    setSortOrder(direction === "asc" ? "asc" : "desc");
    setPage(1);
  };
  return <div className="page deal-workspace">
    <div className="deal-page-heading">
      <div><span className="eyebrow">SALES WORKSPACE</span><h1>Deal pipeline</h1><p>Track opportunities from initial enquiry to close.</p></div>
      <div className="head-actions"><Button secondary icon="download" onClick={() => void exportDeals()}>Export</Button><Button icon="plus" onClick={() => openNewDeal()}>New deal</Button></div>
    </div>
    <section className="deal-stats-grid" aria-label="Deal statistics">
      <article className="deal-stat-card"><span>Total deals</span><strong>{total}</strong><small>Matching current filters</small></article>
      <article className="deal-stat-card"><span>Active deals</span><strong>{summary.open_count}</strong><small>Open opportunities</small></article>
      <article className="deal-stat-card"><span>Won deals</span><strong>{summary.stage_counts.Won || 0}</strong><small>{formatINR(summary.closed_won_value)} closed</small></article>
      <article className="deal-stat-card"><span>Lost deals</span><strong>{summary.lost_count}</strong><small>Closed opportunities</small></article>
      <article className="deal-stat-card"><span>Pipeline value</span><strong>{formatINR(summary.pipeline_value)}</strong><small>Active deal value</small></article>
      <article className="deal-stat-card"><span>Expected revenue</span><strong>{formatINR(summary.expected_revenue)}</strong><small>Active deals with a close date</small></article>
    </section>
    {error && <p className="auth-error deal-error" role="alert">{error}</p>}
    {notice && <div className="deal-notice" role="status">{notice}</div>}
    <section className="deal-toolbar card" aria-label="Deal filters">
      <label className="deal-search"><span aria-hidden="true">⌕</span><input aria-label="Search deals" placeholder="Search deal ID, customer, property, or location" value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /></label>
      <div className="deal-filter-group">
        <select value={ownerFilter} onChange={(event) => { setOwnerFilter(event.target.value); setPage(1); }} aria-label="Filter by assigned employee"><option value="">All owners</option>{employees.map((employee) => <option value={employee.id} key={employee.id}>{employee.display_name}</option>)}</select>
        <select value={stageFilter} onChange={(event) => { setStageFilter(event.target.value as DealStage | ""); setPage(1); }} aria-label="Filter by deal stage"><option value="">All stages</option>{dealStageOptions.map((stage) => <option value={stage} key={stage}>{stage}</option>)}</select>
        <label className="deal-date-filter"><span>Close from</span><input type="date" value={expectedFrom} onChange={(event) => { setExpectedFrom(event.target.value); setPage(1); }} aria-label="Expected close from" /></label>
        <label className="deal-date-filter"><span>Close to</span><input type="date" value={expectedTo} onChange={(event) => { setExpectedTo(event.target.value); setPage(1); }} aria-label="Expected close to" /></label>
        <select value={`${sortBy}_${sortOrder}`} onChange={(event) => setSort(event.target.value)} aria-label="Sort deals">
          <option value="created_at_desc">Newest first</option><option value="created_at_asc">Oldest first</option>
          <option value="amount_desc">Value: high to low</option><option value="amount_asc">Value: low to high</option>
        </select>
        <div className="deal-view-toggle" role="group" aria-label="Choose deal view">
          <button type="button" className={view === "board" ? "active" : ""} onClick={() => setView("board")}>▦ <span>Board</span></button>
          <button type="button" className={view === "list" ? "active" : ""} onClick={() => setView("list")}>☷ <span>List</span></button>
        </div>
      </div>
      {(query || stageFilter || ownerFilter || expectedFrom || expectedTo) && <button className="deal-clear-filters" type="button" onClick={resetFilters}>Clear filters</button>}
      <span className="deal-result-count">{loading ? "Loading deals…" : `${total} ${total === 1 ? "opportunity" : "opportunities"}`}</span>
    </section>
    {loading && !deals.length && <div className="deal-state card">Loading deals from the CRM…</div>}
    {!loading && total === 0 && <div className="deal-state card">
      <b>{query || stageFilter || ownerFilter || expectedFrom || expectedTo ? "No deals match these filters" : "Your pipeline is ready"}</b>
      <span>{query || stageFilter || ownerFilter || expectedFrom || expectedTo ? "Try broadening your search or clearing the filters." : "Create a deal from existing CRM records or enter a new customer and property."}</span>
      {!(query || stageFilter || ownerFilter || expectedFrom || expectedTo) && <Button icon="plus" onClick={() => openNewDeal()}>Create first deal</Button>}
    </div>}
    {total > 0 && view === "board" && <div className="deal-pipeline-board">
      {dealLanes.map((lane) => {
        const laneDeals = deals.filter((deal) => lane.stages.includes(deal.stage));
        return <section className={`deal-lane ${lane.tone}`} key={lane.key}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const draggedDeal = deals.find((deal) => deal.id === draggedDealId);
            if (draggedDeal) void changeStage(draggedDeal, lane.stages[0]);
            setDraggedDealId("");
          }}>
          <header><div><h2>{lane.label}</h2><span className="deal-lane-count">{countForLane(lane.stages)}</span></div><button type="button" aria-label={`Create ${lane.label} deal`} onClick={() => openNewDeal(lane.stages[0])}>+</button></header>
          <p className="deal-lane-total">{formatINR(valueForLane(lane.stages))}</p>
          <div className="deal-lane-cards">
            {laneDeals.map((deal) => <article className="deal-opportunity card" key={deal.id} draggable onDragStart={() => setDraggedDealId(deal.id)} onClick={() => setDetailDeal(deal)}>
              <div className="deal-card-top"><span className="deal-reference">{`DL-${deal.id.slice(0, 6).toUpperCase()}`}</span><button type="button" aria-label={`Edit ${deal.title}`} onClick={(event) => { event.stopPropagation(); openEditDeal(deal); }}>›</button></div>
              <Badge tone={dealStageTone(deal.stage)}>{deal.stage}</Badge>
              <h3>{deal.lead_name}</h3>
              {deal.lead_phone && <p className="deal-card-contact">{deal.lead_phone}{deal.lead_email ? ` · ${deal.lead_email}` : ""}</p>}
              <p className="deal-card-property">{deal.property_name}</p>
              <p className="deal-card-location">{[deal.property_location, deal.property_city].filter(Boolean).join(", ") || "Location not provided"}</p>
              <strong className="deal-card-value">{formatINR(deal.amount)}</strong>
              <footer><span>◷ {deal.expected_close_date ? dealDateLabel(deal.expected_close_date) : "Close date not set"}</span><span className="deal-owner-avatar" title={deal.assigned_to_name || "Unassigned"}>{(deal.assigned_to_name || "—").split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</span></footer>
              <select aria-label={`Change ${deal.title} stage`} value={deal.stage} onClick={(event) => event.stopPropagation()} onChange={(event) => { event.stopPropagation(); void changeStage(deal, event.target.value as DealStage); }}>
                {dealStageOptions.map((stage) => <option key={stage} value={stage}>{stage}</option>)}
              </select>
            </article>)}
            {!loading && !laneDeals.length && <div className="deal-lane-empty">No deals in this stage</div>}
          </div>
        </section>;
      })}
    </div>}
    {total > 0 && view === "list" && <div className="deal-list-card card">
      <div className="table-wrap"><table>
        <thead><tr><th>Deal</th><th>Customer</th><th>Property</th><th>Owner</th><th>Value</th><th>Stage</th><th>Expected close</th><th>Actions</th></tr></thead>
        <tbody>{deals.map((deal) => <tr key={deal.id} className="clickable-row" tabIndex={0} aria-label={`Open deal ${deal.title}`} onClick={() => setDetailDeal(deal)} onKeyDown={(event) => {
          if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
            event.preventDefault();
            setDetailDeal(deal);
          }
        }}>
          <td><button className="deal-table-link" type="button" onClick={(event) => { event.stopPropagation(); setDetailDeal(deal); }}>{deal.title}<span>{`DL-${deal.id.slice(0, 6).toUpperCase()}`}</span></button></td>
          <td>{deal.lead_name}{(deal.lead_phone || deal.lead_email) && <small>{deal.lead_phone || deal.lead_email}</small>}</td>
          <td>{deal.property_name}<small>{[deal.property_location, deal.property_city].filter(Boolean).join(", ")}</small></td>
          <td>{deal.assigned_to_name || "Unassigned"}</td>
          <td><b>{formatINR(deal.amount)}</b></td>
          <td><select aria-label={`Change ${deal.title} stage`} value={deal.stage} onClick={(event) => event.stopPropagation()} onChange={(event) => void changeStage(deal, event.target.value as DealStage)}>{dealStageOptions.map((stage) => <option key={stage}>{stage}</option>)}</select></td>
          <td>{dealDateLabel(deal.expected_close_date)}</td>
          <td><div className="deal-row-actions"><button type="button" onClick={(event) => { event.stopPropagation(); openEditDeal(deal); }}>Edit</button>{canManage && <button type="button" className="danger-link" onClick={(event) => { event.stopPropagation(); setDeleteTarget(deal); }}>Archive</button>}</div></td>
        </tr>)}</tbody>
      </table></div>
    </div>}
    {total > pageSize && <div className="pagination">
      <span>Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} deals</span>
      <div><button disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</button><span>Page {page} of {pageCount}</span><button disabled={page >= pageCount} onClick={() => setPage((current) => Math.min(pageCount, current + 1))}>Next</button></div>
    </div>}
    {formOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) { setFormOpen(false); setSelectedDeal(null); } }}>
      <section className="modal deal-modal deal-editor" role="dialog" aria-modal="true" aria-labelledby="deal-form-title">
        <header><div><span className="eyebrow">{selectedDeal ? `EDIT DEAL · DL-${selectedDeal.id.slice(0, 6).toUpperCase()}` : "NEW OPPORTUNITY"}</span><h2 id="deal-form-title">{selectedDeal ? "Update deal" : "Create a deal"}</h2><p>{selectedDeal ? "Update the opportunity details and progress." : "Link CRM records or save a standalone opportunity."}</p></div><button onClick={() => { setFormOpen(false); setSelectedDeal(null); }} aria-label="Close deal form">×</button></header>
        <form onSubmit={submitDeal}>
          {!selectedDeal && <div className="deal-source-tabs" role="tablist" aria-label="Deal record source">
            <button type="button" role="tab" aria-selected={recordMode === "existing"} className={recordMode === "existing" ? "active" : ""} onClick={() => setRecordMode("existing")}>Existing CRM records</button>
            <button type="button" role="tab" aria-selected={recordMode === "manual"} className={recordMode === "manual" ? "active" : ""} onClick={() => setRecordMode("manual")}>Enter new details</button>
          </div>}
          {recordMode === "existing" && !selectedDeal && <>
            <div className="deal-form-section-title"><b>Link existing records</b><span>Nothing new will be created in Leads or Properties.</span></div>
            <label className="deal-lead-search">Find a lead<input value={leadQuery} onChange={(event) => setLeadQuery(event.target.value)} placeholder="Search name, phone, or email" /></label>
            <div className="form-grid">
              <label>Lead<select name="lead_id" value={selectedLeadId} onChange={(event) => setSelectedLeadId(event.target.value)} required><option value="">Select an open lead</option>{openLeads.map((lead) => <option value={lead.id} key={lead.id}>{lead.customer_name} · {lead.phone}</option>)}</select></label>
              <label>Property<select name="property_id" value={selectedPropertyId} onChange={(event) => { const id = event.target.value; setSelectedPropertyId(id); const property = crmProperties.find((item) => item.id === id); if (property) setAmountDraft(String(property.price)); }} required><option value="">Select a CRM property</option>{crmProperties.map((property) => <option value={property.id} key={property.id}>{property.name} · {property.city}</option>)}</select></label>
            </div>
            {selectedLead && <div className="deal-record-preview"><b>{selectedLead.customer_name}</b><span>{[selectedLead.phone, selectedLead.email].filter(Boolean).join(" · ")}</span></div>}
            {selectedProperty && <div className="deal-record-preview"><b>{selectedProperty.name}</b><span>{[selectedProperty.location, selectedProperty.city, selectedProperty.property_type, formatINR(selectedProperty.price)].filter(Boolean).join(" · ")}</span></div>}
            {!openLeads.length && <small className="deal-form-hint">No open lead matches. Search another customer or choose manual entry.</small>}
            {leadTotal > leads.length && <small className="deal-form-hint">Showing up to 100 leads. Use search to find other records.</small>}
          </>}
          {(recordMode === "manual" || (selectedDeal && (!selectedDeal.lead_id || !selectedDeal.property_id))) && <div className="deal-manual-panel">
            <div className="deal-form-section-title"><b>Standalone deal details</b><span>Saved on this deal only; no Lead or Property record is created.</span></div>
            <div className="form-grid">
              {!selectedDeal?.lead_id && <><label>Customer name<input name="customer_name" required minLength={2} defaultValue={selectedDeal?.lead_name === "Unlinked customer" ? "" : selectedDeal?.lead_name} placeholder="Customer name" /></label><label>Phone number<input name="customer_phone" required minLength={5} defaultValue={selectedDeal?.lead_phone} placeholder="+91 00000 00000" /></label><label>Email address<input name="customer_email" type="email" defaultValue={selectedDeal?.lead_email || ""} placeholder="name@email.com" /></label></>}
              {!selectedDeal?.property_id && <><label>Property name<input name="property_name" required minLength={2} defaultValue={selectedDeal?.property_name === "Unlinked property" ? "" : selectedDeal?.property_name} placeholder="Property name" /></label><label>Property location<input name="property_location" required minLength={2} defaultValue={selectedDeal?.property_location || ""} placeholder="Neighborhood / address" /></label><label>City<input name="property_city" required minLength={2} defaultValue={selectedDeal?.property_city} placeholder="City" /></label><label>Property value (₹)<input name="property_price" type="number" min="0" step="0.01" defaultValue={selectedDeal?.property_price ?? ""} placeholder="Property value" /></label></>}
            </div>
          </div>}
          {selectedDeal?.lead_id && selectedDeal?.property_id && <div className="deal-linked-records"><span>CRM LEAD<b>{selectedDeal.lead_name}</b><small>{[selectedDeal.lead_phone, selectedDeal.lead_email].filter(Boolean).join(" · ")}</small></span><span>CRM PROPERTY<b>{selectedDeal.property_name}</b><small>{[selectedDeal.property_location, selectedDeal.property_city, selectedDeal.property_price ? formatINR(selectedDeal.property_price) : ""].filter(Boolean).join(" · ")}</small></span></div>}
          <div className="deal-form-section-title"><b>Opportunity details</b></div>
          <div className="form-grid">
            <label>Deal value (₹)<input name="amount" type="number" min="0" step="0.01" required value={amountDraft} onChange={(event) => setAmountDraft(event.target.value)} placeholder="0" /></label>
            <label>Deal stage<select name="stage" value={stageDraft} onChange={(event) => setStageDraft(event.target.value as DealStage)}>{dealStageOptions.map((stage) => <option key={stage}>{stage}</option>)}</select></label>
            <label>Expected closing date<input name="expected_close_date" type="date" defaultValue={selectedDeal?.expected_close_date || ""} /></label>
            <label>Assigned employee<select name="assigned_to" defaultValue={selectedDeal?.assigned_to || ""}><option value="">Unassigned</option>{employees.map((person) => <option value={person.id} key={person.id}>{person.display_name}</option>)}</select></label>
            <label className="full">Notes<textarea name="notes" defaultValue={selectedDeal?.notes || ""} placeholder="Add context, next steps, or negotiation details" /></label>
          </div>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <footer><Button secondary disabled={saving} onClick={() => { setFormOpen(false); setSelectedDeal(null); }}>Cancel</Button><Button type="submit" disabled={saving || (!selectedDeal && recordMode === "existing" && (!selectedLeadId || !selectedPropertyId))}>{saving ? "Saving..." : selectedDeal ? "Save changes" : "Create deal"}</Button></footer>
        </form>
      </section>
    </div>}
    {detailDeal && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setDetailDeal(null); }}><section className="modal deal-modal deal-detail-drawer" role="dialog" aria-modal="true" aria-labelledby="deal-detail-title">
      <header><div><span className="eyebrow">DEAL DETAILS · DL-{detailDeal.id.slice(0, 6).toUpperCase()}</span><h2 id="deal-detail-title">{detailDeal.title}</h2><p>Created {dealDateLabel(detailDeal.created_at)}</p></div><button onClick={() => setDetailDeal(null)} aria-label="Close deal details">×</button></header>
      <div className="deal-detail-summary"><Badge tone={dealStageTone(detailDeal.stage)}>{detailDeal.stage}</Badge><strong>{formatINR(detailDeal.amount)}</strong></div>
      <div className="deal-detail-grid">
        <div><span>CUSTOMER / LEAD</span><b>{detailDeal.lead_name}</b><small>{detailDeal.lead_id ? "Linked CRM lead" : "Standalone deal details"}</small></div>
        {(detailDeal.lead_phone || detailDeal.lead_email) && <div><span>PHONE & EMAIL</span>{detailDeal.lead_phone && <b>{detailDeal.lead_phone}</b>}{detailDeal.lead_email && <small>{detailDeal.lead_email}</small>}</div>}
        <div><span>PROPERTY</span><b>{detailDeal.property_name}</b><small>{[detailDeal.property_location, detailDeal.property_city].filter(Boolean).join(", ") || "Location not provided"}</small></div>
        <div><span>PROPERTY VALUE</span><b>{detailDeal.property_price === null ? "Not provided" : formatINR(detailDeal.property_price)}</b><small>{detailDeal.property_id ? "Linked CRM property" : "Standalone property details"}</small></div>
        <div><span>ASSIGNED EMPLOYEE</span><b>{detailDeal.assigned_to_name || "Unassigned"}</b><small>Created by {detailDeal.created_by_name || "CRM employee"}</small></div>
        <div><span>EXPECTED CLOSE</span><b>{dealDateLabel(detailDeal.expected_close_date)}</b><small>Updated {dealDateLabel(detailDeal.updated_at)}</small></div>
        <div className="deal-detail-notes"><span>NOTES</span><p>{detailDeal.notes || "No deal notes yet."}</p></div>
        <div><span>SITE VISIT</span><b>{detailDeal.site_visit_at ? new Date(detailDeal.site_visit_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) + " IST" : "Not scheduled"}</b><small>{detailDeal.site_visit_status || "No site visit linked"}</small></div>
        <div><span>RESERVATION</span><b>{detailDeal.booking_date ? dealDateLabel(detailDeal.booking_date) : "Not booked"}</b><small>{detailDeal.booking_status || "No reservation linked"}</small></div>
      </div>
      <section className="deal-activity"><h3>Activity history</h3>{activityError && <p className="auth-error" role="alert">{activityError}</p>}{dealActivity.length ? dealActivity.map((activity) => <article key={activity.id}><i /><div><b>{activity.action}</b><span>{activity.employee_name}{activity.new_status ? ` · ${activity.new_status}` : ""}</span><time>{new Date(activity.created_at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</time></div></article>) : !activityError && <p>No deal activity recorded yet.</p>}</section>
      <footer><Button secondary onClick={() => setDetailDeal(null)}>Close</Button><Button onClick={() => { setDetailDeal(null); openEditDeal(detailDeal); }}>Edit deal</Button>{canManage && <Button className="danger-button" onClick={() => { setDeleteTarget(detailDeal); setDetailDeal(null); }}>Archive</Button>}</footer>
    </section></div>}
    {deleteTarget && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setDeleteTarget(null); }}><section className="modal deal-delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="deal-archive-title">
      <header><div><span className="eyebrow">ARCHIVE OPPORTUNITY</span><h2 id="deal-archive-title">Archive this deal?</h2></div><button disabled={saving} onClick={() => setDeleteTarget(null)} aria-label="Close">×</button></header>
      <p>{deleteTarget.title} will be hidden from the active pipeline. Its deal history and linked CRM records will be preserved.</p>
      <footer><Button secondary disabled={saving} onClick={() => setDeleteTarget(null)}>Cancel</Button><Button className="danger-button" disabled={saving} onClick={() => void archiveSelectedDeal()}>{saving ? "Archiving…" : "Archive deal"}</Button></footer>
    </section></div>}
  </div>;
}

function kolkataDateParts(value: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(value);
  return Object.fromEntries(parts.map((part) => [part.type, part.value]));
}

function calendarDateKey(value: string) {
  const parts = kolkataDateParts(new Date(value));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function CalendarPage({ setPage, properties, reloadKey, onChanged, focusDate, onFocusDateApplied }: {
  setPage: (page: Page) => void;
  properties: CrmProperty[];
  reloadKey: number;
  onChanged: () => void;
  focusDate: string | null;
  onFocusDateApplied: () => void;
}) {
  const todayParts = kolkataDateParts(new Date());
  const todayKey = `${todayParts.year}-${todayParts.month}-${todayParts.day}`;
  const [month, setMonth] = useState(() => {
    const [focusYear, focusMonth] = focusDate?.split("-").map(Number) || [];
    return new Date(Date.UTC(
      focusYear || Number(todayParts.year),
      (focusMonth || Number(todayParts.month)) - 1,
      1,
    ));
  });
  const [selectedDate, setSelectedDate] = useState(focusDate || todayKey);
  const [events, setEvents] = useState<CalendarItem[]>([]);
  const [upcomingEvents, setUpcomingEvents] = useState<CalendarItem[]>([]);
  const [upcomingLoading, setUpcomingLoading] = useState(true);
  const [upcomingHasLoaded, setUpcomingHasLoaded] = useState(false);
  const [upcomingError, setUpcomingError] = useState("");
  const [employees, setEmployees] = useState<CrmEmployee[]>([]);
  const [leads, setLeads] = useState<CrmLead[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const [eventOpen, setEventOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<CalendarItem | null>(null);
  const [viewingItem, setViewingItem] = useState<CalendarItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [eventTypeFilter, setEventTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const crmProperties = properties.filter((property) => !property.is_demo);
  const year = month.getUTCFullYear();
  const monthIndex = month.getUTCMonth();
  const days = useMemo(() => {
    const firstWeekday = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
    const firstDay = new Date(Date.UTC(year, monthIndex, 1 - firstWeekday));
    return Array.from({ length: 42 }, (_, index) => new Date(Date.UTC(
      firstDay.getUTCFullYear(),
      firstDay.getUTCMonth(),
      firstDay.getUTCDate() + index,
    )));
  }, [year, monthIndex]);
  const dateKey = (date: Date) => date.toISOString().slice(0, 10);
  const from = `${dateKey(days[0])}T00:00:00+05:30`;
  const to = `${dateKey(new Date(days[41].getTime() + 24 * 60 * 60 * 1000))}T00:00:00+05:30`;

  useEffect(() => {
    let active = true;
    setLoading(true);
    listCalendarEvents(from, to).then((result) => {
      if (!active) return;
      setEvents(result.events);
      setError("");
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load calendar events.");
    }).finally(() => {
      if (active) {
        setLoading(false);
        setHasLoaded(true);
      }
    });
    return () => { active = false; };
  }, [from, to, reloadKey]);

  useEffect(() => {
    let active = true;
    const start = `${todayKey}T00:00:00+05:30`;
    const end = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    setUpcomingLoading(true);
    listCalendarEvents(start, end).then((result) => {
      if (active) {
        setUpcomingEvents(result.events);
        setUpcomingError("");
      }
    }).catch((loadError: unknown) => {
      if (active) setUpcomingError(loadError instanceof Error ? loadError.message : "Unable to load upcoming events.");
    }).finally(() => {
      if (active) {
        setUpcomingLoading(false);
        setUpcomingHasLoaded(true);
      }
    });
    return () => { active = false; };
  }, [todayKey, reloadKey]);

  useEffect(() => {
    let active = true;
    Promise.all([listEmployees(), listLeads({ page: 1, limit: 100 })]).then(([employeeResult, leadResult]) => {
      if (!active) return;
      setEmployees(employeeResult.users);
      setLeads(leadResult.leads);
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load calendar options.");
    });
    return () => { active = false; };
  }, [reloadKey]);

  useEffect(() => {
    if (!focusDate) return;
    const [focusYear, focusMonth] = focusDate.split("-").map(Number);
    setMonth(new Date(Date.UTC(focusYear, focusMonth - 1, 1)));
    setSelectedDate(focusDate);
    onFocusDateApplied();
  }, [focusDate, onFocusDateApplied]);

  const monthTitle = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(month);
  const eventTime = (value: string) => new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
  const eventDateTime = (value: string) => {
    const parts = kolkataDateParts(new Date(value));
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
  };
  const allEvents = Array.from(new Map(
    [...events, ...upcomingEvents].map((item) => [`${item.source_type}-${item.id}`, item]),
  ).values());
  const eventStatus = (item: CalendarItem) => {
    if (item.source_type === "calendar_event") return "team";
    const status = (item.status || "").toLowerCase();
    if (status.includes("cancel")) return "cancelled";
    if (status.includes("complete")) return "completed";
    if (status === "confirmed") return "confirmed";
    return "pending";
  };
  const matchesFilters = (item: CalendarItem) => (
    (eventTypeFilter === "all" || item.event_type === eventTypeFilter)
    && (statusFilter === "all" || eventStatus(item) === statusFilter)
  );
  const selectedDayEvents = allEvents
    .filter((item) => calendarDateKey(item.starts_at) === selectedDate && matchesFilters(item))
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  const upcomingPanelList = upcomingEvents
    .filter((item) => Date.parse(item.starts_at) > Date.now()
      && !["completed", "cancelled"].includes(eventStatus(item))
      && matchesFilters(item))
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
    .slice(0, 5);
  const visibleEventTypes = Array.from(new Set(allEvents.map((item) => item.event_type))).sort();
  const openNewEvent = (date = selectedDate) => {
    selectCalendarDate(date);
    setEditingEvent(null);
    setEventOpen(true);
  };
  const toApiDateTime = (date: string, time: string) => `${date}T${time}:00+05:30`;

  const saveEvent = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const date = String(form.get("date") || "");
    const startTime = String(form.get("start_time") || "");
    const endTime = String(form.get("end_time") || "");
    const startsAt = toApiDateTime(date, startTime);
    const endsAt = toApiDateTime(date, endTime);
    if (new Date(endsAt) <= new Date(startsAt)) {
      setError("The event end time must be after its start time.");
      return;
    }
    const data = {
      title: String(form.get("title") || "").trim(),
      description: String(form.get("description") || "").trim(),
      event_type: String(form.get("event_type") || "Meeting") as Exclude<CalendarEventType, "Site Visit" | "Reservation">,
      starts_at: startsAt,
      ends_at: endsAt,
      timezone: "Asia/Kolkata" as const,
      assigned_to: String(form.get("assigned_to") || "") || null,
      lead_id: String(form.get("lead_id") || "") || null,
      property_id: String(form.get("property_id") || "") || null,
    };
    setSaving(true);
    try {
      if (editingEvent) {
        await updateCalendarEvent(editingEvent.id, data);
      } else {
        await createCalendarEvent(data);
      }
      setEventOpen(false);
      setEditingEvent(null);
      setError("");
      onChanged();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save calendar event.");
    } finally {
      setSaving(false);
    }
  };

  const openCalendarItem = (item: CalendarItem) => {
    if (item.source_type !== "calendar_event") {
      setViewingItem(item);
      return;
    }
    setSelectedDate(eventDateTime(item.starts_at).date);
    setEditingEvent(item);
    setEventOpen(true);
  };
  const moveMonth = (offset: number) => {
    const nextMonth = new Date(Date.UTC(year, monthIndex + offset, 1));
    setMonth(nextMonth);
    setSelectedDate(`${nextMonth.getUTCFullYear()}-${String(nextMonth.getUTCMonth() + 1).padStart(2, "0")}-01`);
  };
  const selectCalendarDate = (date: string) => {
    const [selectedYear, selectedMonth] = date.split("-").map(Number);
    setMonth(new Date(Date.UTC(selectedYear, selectedMonth - 1, 1)));
    setSelectedDate(date);
  };
  const goToToday = () => {
    setMonth(new Date(Date.UTC(Number(todayParts.year), Number(todayParts.month) - 1, 1)));
    setSelectedDate(todayKey);
  };
  const eventTooltip = (item: CalendarItem) => [
    `${eventTime(item.starts_at)} · ${item.title}`,
    item.lead_name ? `Customer: ${item.lead_name}` : "",
    item.property_name ? `Property: ${item.property_name}` : "",
    item.property_location ? `Location: ${item.property_location}` : "",
    `Status: ${item.status || item.event_type}`,
    item.assigned_to_name ? `Assigned to: ${item.assigned_to_name}` : "",
    item.description || "",
  ].filter(Boolean).join("\n");

  return <div className="page">
    <PageHead eyebrow="SCHEDULE · ASIA/KOLKATA" title="Calendar" text="Schedule team events alongside CRM site visits." action={<Button icon="plus" onClick={() => openNewEvent()}>Schedule event</Button>} />
    {error && <p className="auth-error" role="alert">{error}</p>}
    <div className="calendar-layout">
      <section className="calendar-main card">
        <div className="calendar-head">
          <div><button aria-label="Previous month" onClick={() => moveMonth(-1)}><Icon name="arrow" size={16} /></button><h3>{monthTitle}</h3><button aria-label="Next month" onClick={() => moveMonth(1)}><Icon name="arrow" size={16} /></button></div>
          <span className="calendar-timezone">Asia/Kolkata</span>
        </div>
        <div className="calendar-toolbar">
          <div className="calendar-filters">
            <Button secondary onClick={goToToday}>Today</Button>
            <label>Event type<select value={eventTypeFilter} onChange={(event) => setEventTypeFilter(event.target.value)}>
              <option value="all">All event types</option>
              {visibleEventTypes.map((type) => <option value={type} key={type}>{type}</option>)}
            </select></label>
            <label>Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="all">All statuses</option>
              <option value="pending">Pending</option>
              <option value="confirmed">Confirmed</option>
              <option value="completed">Completed</option>
              <option value="cancelled">Cancelled</option>
              <option value="team">Team event</option>
            </select></label>
          </div>
          <div className="calendar-legend" aria-label="Event status legend">
            {([
              ["pending", "Pending"],
              ["confirmed", "Confirmed"],
              ["completed", "Completed"],
              ["cancelled", "Cancelled"],
              ["team", "Team event"],
            ] as const).map(([tone, label]) => <span key={tone}><i className={`calendar-status-dot calendar-status-${tone}`}/>{label}</span>)}
          </div>
        </div>
        <div className="weekdays">{["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"].map((day) => <span key={day}>{day}</span>)}</div>
        <div className="calendar-grid" key={`${year}-${monthIndex}`}>
          {days.map((date) => {
            const key = dateKey(date);
            const dayEvents = allEvents.filter((item) => calendarDateKey(item.starts_at) === key);
            const visibleDayEvents = dayEvents.filter(matchesFilters);
            const inMonth = date.getUTCMonth() === monthIndex;
            return <div key={key} className={`${inMonth ? "" : "muted"} ${key === todayKey ? "today" : ""} ${key === selectedDate ? "selected-day" : ""}`} onClick={() => selectCalendarDate(key)}>
              <div className="calendar-day-heading">
                <button className="calendar-day-number" onClick={(clickEvent) => { clickEvent.stopPropagation(); openNewEvent(key); }}>{date.getUTCDate()}</button>
                {key === todayKey && <span className="calendar-today-count" aria-label={`${dayEvents.length} events today`}>{dayEvents.length}</span>}
              </div>
              {visibleDayEvents.slice(0, 3).map((item) => <button
                type="button"
                key={`${item.source_type}-${item.id}`}
                className={`event calendar-event calendar-status-${eventStatus(item)}`}
                title={eventTooltip(item)}
                onClick={(clickEvent) => { clickEvent.stopPropagation(); openCalendarItem(item); }}
              >
                <span className="calendar-event-main"><time>{eventTime(item.starts_at)}</time><b>{item.lead_name || item.title}</b></span>
                <span className="calendar-event-property">{item.property_name || (item.source_type === "calendar_event" ? item.event_type : "Property not linked")}</span>
              </button>)}
              <div className="calendar-mobile-dots" aria-hidden="true">
                {visibleDayEvents.slice(0, 4).map((item) => <i className={`calendar-status-${eventStatus(item)}`} key={`${item.source_type}-${item.id}`}/>)}
              </div>
              {visibleDayEvents.length > 3 && <button type="button" className="calendar-more" onClick={(clickEvent) => { clickEvent.stopPropagation(); selectCalendarDate(key); }}>+{visibleDayEvents.length - 3} more</button>}
            </div>;
          })}
        </div>
        {loading && !hasLoaded && <LoadingSkeleton rows={4} />}
      </section>
      <aside className="calendar-side card" key={selectedDate}>
        <section className="calendar-panel-section">
          <span className="section-kicker">SELECTED DATE</span>
          <h3>{new Date(`${selectedDate}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" })}</h3>
          <div className="calendar-agenda">
            {selectedDayEvents.map((item) => <button className={`calendar-agenda-item calendar-status-${eventStatus(item)}`} key={`${item.source_type}-${item.id}`} title={eventTooltip(item)} onClick={() => openCalendarItem(item)}>
              <i className={`calendar-status-dot calendar-status-${eventStatus(item)}`} />
              <time>{eventTime(item.starts_at)}</time>
              <span><b>{item.lead_name || item.title}</b><small>{item.property_name || item.event_type} · {item.status || item.event_type}{item.assigned_to_name ? ` · ${item.assigned_to_name}` : ""}</small></span>
            </button>)}
            {!loading && selectedDayEvents.length === 0 && <EmptyState icon="calendar" title="No events on this date" description="Add a calendar event or choose another day." actionLabel="Add event" onAction={() => openNewEvent()} />}
          </div>
          <Button secondary onClick={() => openNewEvent()}>Add event on this date</Button>
        </section>
        <section className="calendar-panel-section calendar-upcoming">
          <div className="calendar-upcoming-heading"><div><span className="section-kicker">UP NEXT</span><h3>Upcoming</h3></div><span>Next 5 events</span></div>
          <div className="calendar-agenda">
            {upcomingPanelList.map((item) => <button className={`calendar-agenda-item calendar-status-${eventStatus(item)}`} key={`${item.source_type}-${item.id}`} title={eventTooltip(item)} onClick={() => selectCalendarDate(calendarDateKey(item.starts_at))}>
              <i className={`calendar-status-dot calendar-status-${eventStatus(item)}`} />
              <time>{eventTime(item.starts_at)}</time>
              <span><b>{item.lead_name || item.title}</b><small>{new Date(item.starts_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })} · {item.property_name || item.event_type}</small></span>
            </button>)}
            {upcomingError && <p className="auth-error" role="alert">{upcomingError}</p>}
            {!upcomingLoading && !upcomingError && upcomingPanelList.length === 0 && <EmptyState icon="calendar" title="No upcoming events" description="Your next scheduled events will appear here." />}
            {upcomingLoading && !upcomingHasLoaded && <LoadingSkeleton rows={2} />}
          </div>
        </section>
        <Button secondary onClick={() => setPage("Bookings")}>Open site visits</Button>
      </aside>
    </div>
    {eventOpen && <div className="modal-backdrop" onMouseDown={(clickEvent) => { if (clickEvent.target === clickEvent.currentTarget) { setEventOpen(false); setEditingEvent(null); } }}>
      <section className="modal calendar-event-modal" role="dialog" aria-modal="true" aria-labelledby="calendar-event-title">
        <header><div><span className="eyebrow">{editingEvent ? "UPDATE CALENDAR EVENT" : "NEW CALENDAR EVENT"}</span><h2 id="calendar-event-title">{editingEvent ? "Edit event" : "Schedule event"}</h2></div><button onClick={() => { setEventOpen(false); setEditingEvent(null); }} aria-label="Close event form"><Icon name="close" /></button></header>
        <form onSubmit={saveEvent}>
          <div className="form-grid">
            <label className="full">Event title<input name="title" required minLength={2} maxLength={180} defaultValue={editingEvent?.title || ""} /></label>
            <label>Event type<select name="event_type" defaultValue={editingEvent?.event_type === "Site Visit" || editingEvent?.event_type === "Reservation" ? "Meeting" : editingEvent?.event_type || "Meeting"}>{(["Meeting", "Follow-up", "Other"] as const).map((type) => <option key={type}>{type}</option>)}</select></label>
            <label>Date<input name="date" type="date" required defaultValue={editingEvent ? eventDateTime(editingEvent.starts_at).date : selectedDate} /></label>
            <label>Starts at (Asia/Kolkata)<input name="start_time" type="time" required defaultValue={editingEvent ? eventDateTime(editingEvent.starts_at).time : "10:00"} /></label>
            <label>Ends at (Asia/Kolkata)<input name="end_time" type="time" required defaultValue={editingEvent ? eventDateTime(editingEvent.ends_at).time : "11:00"} /></label>
            <label>Assign to<select name="assigned_to" defaultValue={editingEvent?.assigned_to || ""}><option value="">Unassigned</option>{editingEvent?.assigned_to && !employees.some((person) => person.id === editingEvent.assigned_to) && <option value={editingEvent.assigned_to}>{editingEvent.assigned_to_name || "Current assignee"}</option>}{employees.map((person) => <option key={person.id} value={person.id}>{person.display_name}</option>)}</select></label>
            <label>Related lead<select name="lead_id" defaultValue={editingEvent?.lead_id || ""}><option value="">No linked lead</option>{editingEvent?.lead_id && !leads.some((lead) => lead.id === editingEvent.lead_id) && <option value={editingEvent.lead_id}>{editingEvent.lead_name || "Current lead"}</option>}{leads.map((lead) => <option key={lead.id} value={lead.id}>{lead.customer_name}</option>)}</select></label>
            <label>Related property<select name="property_id" defaultValue={editingEvent?.property_id || ""}><option value="">No linked property</option>{editingEvent?.property_id && !crmProperties.some((property) => property.id === editingEvent.property_id) && <option value={editingEvent.property_id}>{editingEvent.property_name || "Current property"}</option>}{crmProperties.map((property) => <option key={property.id} value={property.id}>{property.name} · {property.city}</option>)}</select></label>
            <label className="full">Notes<textarea name="description" defaultValue={editingEvent?.description || ""} /></label>
          </div>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <footer><Button secondary onClick={() => { setEventOpen(false); setEditingEvent(null); }}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving..." : editingEvent ? "Save changes" : "Schedule event"}</Button></footer>
        </form>
      </section>
    </div>}
    {viewingItem && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setViewingItem(null); }}><section className="modal calendar-event-modal">
      <header><div><span className="eyebrow">{viewingItem.source_type === "site_visit" ? "SITE VISIT" : "PROPERTY RESERVATION"}</span><h2>{viewingItem.title}</h2></div><button onClick={() => setViewingItem(null)} aria-label="Close calendar details"><Icon name="close"/></button></header>
      <div className="booking-detail-grid">
        <div><span>CUSTOMER</span><b>{viewingItem.lead_name || "Not provided"}</b></div><div><span>PROPERTY</span><b>{viewingItem.property_name || "Not linked"}</b></div>
        <div><span>LOCATION</span><b>{viewingItem.property_location || "Not provided"}</b></div><div><span>DATE & TIME</span><b>{new Date(viewingItem.starts_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST</b></div>
        <div><span>ASSIGNED EMPLOYEE</span><b>{viewingItem.assigned_to_name || "Unassigned"}</b></div><div><span>STATUS</span><Badge tone={viewingItem.status === "Completed" || viewingItem.status === "Confirmed" ? "green" : "amber"}>{viewingItem.status || viewingItem.event_type}</Badge></div>
      </div>
      <footer><Button secondary onClick={() => setViewingItem(null)}>Close</Button><Button onClick={() => {
        const target = viewingItem.source_type;
        setViewingItem(null);
        setPage("Bookings");
      }}>{viewingItem.source_type === "site_visit" ? "Open booking" : "Open reservation"}</Button></footer>
    </section></div>}
  </div>;
}

const taskColumns: { status: TaskStatus; label: string; tone: string }[] = [
  { status: "To do", label: "Assigned", tone: "blue" },
  { status: "Accepted", label: "Accepted", tone: "violet" },
  { status: "In progress", label: "In progress", tone: "amber" },
  { status: "Completed", label: "Completed", tone: "green" },
];

function taskStatusLabel(task: CrmTask) {
  if (task.is_overdue) return "Overdue";
  return task.status === "To do" ? "Assigned" : task.status;
}

function TaskDetailsDialog({
  task,
  user,
  onClose,
  onTaskUpdated,
  onEdit,
}: {
  task: CrmTask;
  user: CrmUser;
  onClose: () => void;
  onTaskUpdated: (task: CrmTask) => void;
  onEdit?: () => void;
}) {
  const [notes, setNotes] = useState<CrmTaskNote[]>([]);
  const [noteContent, setNoteContent] = useState("");
  const [loadingNotes, setLoadingNotes] = useState(true);
  const [savingNote, setSavingNote] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setLoadingNotes(true);
    setNotes([]);
    setError("");
    getTaskNotes(task.id).then((result) => {
      if (active) setNotes(result.notes);
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load task notes.");
    }).finally(() => {
      if (active) setLoadingNotes(false);
    });
    return () => { active = false; };
  }, [task.id]);

  const updateStatus = async (status: TaskStatus) => {
    setUpdating(true);
    setError("");
    try {
      const updated = await updateTask(task.id, { status });
      onTaskUpdated(updated);
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Unable to update the task.");
    } finally {
      setUpdating(false);
    }
  };
  const addNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const content = noteContent.trim();
    if (!content || savingNote) return;
    setSavingNote(true);
    setError("");
    try {
      const note = await addTaskNote(task.id, content);
      setNotes((current) => [...current, note]);
      setNoteContent("");
      onTaskUpdated({ ...task, updated_at: note.created_at });
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to add the task note.");
    } finally {
      setSavingNote(false);
    }
  };
  const employeeNextStatus: Partial<Record<TaskStatus, TaskStatus>> = {
    "To do": "Accepted",
    Accepted: "In progress",
    "In progress": "Completed",
  };
  const nextStatus = employeeNextStatus[task.status];
  const dateTime = (value: string) => new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  });
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modal task-modal task-details-modal" role="dialog" aria-modal="true" aria-labelledby="task-details-title">
      <header><div><span className="eyebrow">TASK DETAILS · {task.id}</span><h2 id="task-details-title">{task.title}</h2></div><button type="button" onClick={onClose} aria-label="Close task details"><Icon name="close"/></button></header>
      <div className="booking-detail-grid">
        <div><span>DESCRIPTION</span><b>{task.description || "No description"}</b></div>
        <div><span>ASSIGNED EMPLOYEE</span><b>{task.assigned_to_name || "Unassigned"}</b></div>
        <div><span>ASSIGNED BY</span><b>{task.assigned_by_name || task.created_by_name || "Not recorded"}</b></div>
        <div><span>CUSTOMER</span><b>{task.customer_name || "Not linked"}</b></div>
        <div><span>LEAD</span><b>{task.lead_name || "Not linked"}</b></div>
        <div><span>PROPERTY</span><b>{task.property_name || "Not linked"}</b></div>
        <div><span>DUE DATE</span><b>{formatDueDate(task.due_date)}{task.is_overdue ? " · Overdue" : ""}</b></div>
        <div><span>PRIORITY</span><Badge tone={task.priority === "High" ? "rose" : task.priority === "Medium" ? "blue" : "green"}>{task.priority}</Badge></div>
        <div><span>STATUS</span><Badge tone={task.is_overdue ? "rose" : task.status === "Completed" ? "green" : task.status === "Accepted" ? "violet" : "amber"}>{taskStatusLabel(task)}</Badge></div>
        <div><span>CREATED</span><b>{dateTime(task.created_at)}</b></div>
        <div><span>LAST UPDATED</span><b>{dateTime(task.updated_at)}</b></div>
      </div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      <section className="task-notes">
        <h3>Task notes</h3>
        {loadingNotes ? <p className="communication-state">Loading notes...</p>
          : notes.length ? <div className="task-note-list">{notes.map((note) => <article key={note.id}>
            <header><b>{note.author_name}</b><time>{dateTime(note.created_at)}</time></header><p>{note.content}</p>
          </article>)}</div>
            : <p className="communication-state">No notes have been added.</p>}
        <form onSubmit={(event) => void addNote(event)}>
          <label htmlFor="task-note-content">Add a note</label>
          <textarea id="task-note-content" value={noteContent} onChange={(event) => setNoteContent(event.target.value)} maxLength={5000} rows={3} />
          <Button type="submit" disabled={savingNote || !noteContent.trim()}>{savingNote ? "Saving..." : "Add note"}</Button>
        </form>
      </section>
      <footer>
        {user.role === "admin" && onEdit && <Button secondary onClick={onEdit}>Edit task</Button>}
        {user.role === "admin" ? <label className="task-detail-status">Update status<select value={task.status} disabled={updating} onChange={(event) => void updateStatus(event.target.value as TaskStatus)}>
          {taskColumns.map((column) => <option key={column.status} value={column.status}>{column.label}</option>)}
        </select></label> : nextStatus && <Button disabled={updating} onClick={() => void updateStatus(nextStatus)}>
          {updating ? "Updating..." : nextStatus === "Accepted" ? "Accept task" : nextStatus === "In progress" ? "Start task" : "Mark completed"}
        </Button>}
        <Button secondary onClick={onClose}>Close</Button>
      </footer>
    </section>
  </div>;
}

function Tasks({ properties, reloadKey, onChanged, user }: {
  properties: CrmProperty[];
  reloadKey: number;
  onChanged: () => void;
  user: CrmUser;
}) {
  const [tasks, setTasks] = useState<CrmTask[]>([]);
  const [employees, setEmployees] = useState<CrmEmployee[]>([]);
  const [leads, setLeads] = useState<CrmLead[]>([]);
  const [summary, setSummary] = useState({ open_count: 0, todo_count: 0, accepted_count: 0, in_progress_count: 0, completed_count: 0, due_this_week_count: 0, overdue_count: 0 });
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [editingTask, setEditingTask] = useState<CrmTask | null>(null);
  const [viewingTask, setViewingTask] = useState<CrmTask | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  const pageSize = 50;
  const crmProperties = properties.filter((property) => !property.is_demo);

  useEffect(() => {
    let active = true;
    let loadingRequest = false;
    const load = async (showLoading: boolean) => {
      if (loadingRequest) return;
      loadingRequest = true;
      if (showLoading) setLoading(true);
      try {
        const result = await listTasks({ q: query.trim() || undefined, page, limit: pageSize });
        if (!active) return;
        setTasks(result.tasks);
        setTotal(result.total);
        setSummary(result.summary);
        setError("");
      } catch (loadError: unknown) {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load tasks.");
      } finally {
        if (active && showLoading) {
          setLoading(false);
          setHasLoaded(true);
        }
        loadingRequest = false;
      }
    };
    void load(true);
    const timer = window.setInterval(() => { void load(false); }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [query, page, reloadKey, user.id, user.role]);

  useEffect(() => {
    if (user.role !== "admin") return;
    let active = true;
    Promise.all([listEmployees(), listLeads({ page: 1, limit: 100 })]).then(([employeeResult, leadResult]) => {
      if (!active) return;
      setEmployees(employeeResult.users);
      setLeads(leadResult.leads);
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load task assignment options.");
    });
    return () => { active = false; };
  }, [reloadKey, user.role]);

  const saveTask = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (user.role !== "admin") return;
    const form = new FormData(event.currentTarget);
    const data = {
      title: String(form.get("title") || "").trim(),
      description: String(form.get("description") || "").trim(),
      assigned_to: String(form.get("assigned_to") || "") || null,
      due_date: String(form.get("due_date") || "") || null,
      priority: String(form.get("priority") || "Medium") as TaskPriority,
      status: String(form.get("status") || "To do") as TaskStatus,
      lead_id: String(form.get("lead_id") || "") || null,
      property_id: String(form.get("property_id") || "") || null,
    };
    setSaving(true);
    try {
      if (editingTask) {
        const updated = await updateTask(editingTask.id, data);
        setTasks((current) => current.map((task) => task.id === updated.id ? updated : task));
      } else {
        await createTask({ ...data, status: "To do" });
        setPage(1);
      }
      setFormOpen(false);
      setEditingTask(null);
      setError("");
      onChanged();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Unable to save task.");
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (task: CrmTask, status: TaskStatus) => {
    try {
      const updated = await updateTask(task.id, { status });
      setTasks((current) => current.map((item) => item.id === updated.id ? updated : item));
      setViewingTask((current) => current?.id === updated.id ? updated : current);
      setError("");
      onChanged();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : "Unable to update task status.");
    }
  };

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const priorityTone: Record<TaskPriority, string> = { High: "rose", Medium: "blue", Low: "green" };
  const nextTaskStatus: Partial<Record<TaskStatus, TaskStatus>> = {
    "To do": "Accepted",
    Accepted: "In progress",
    "In progress": "Completed",
  };
  return <div className="page">
    <PageHead eyebrow="EXECUTION" title={user.role === "admin" ? "Tasks" : "My Tasks"} text={user.role === "admin" ? "Assign and track work that moves customer relationships forward." : "Review and update your assigned CRM work."} action={user.role === "admin" ? <Button icon="plus" onClick={() => { setEditingTask(null); setFormOpen(true); }}>Create task</Button> : undefined} />
    <div className="task-stats">
      <article className="task-stat card"><span>Assigned tasks</span><b>{total}</b></article>
      <article className="task-stat card"><span>Pending</span><b>{summary.todo_count + summary.accepted_count}</b></article>
      <article className="task-stat card"><span>In progress</span><b>{summary.in_progress_count}</b></article>
      <article className="task-stat card"><span>Completed</span><b>{summary.completed_count}</b></article>
      <article className="task-stat card"><span>Overdue</span><b>{summary.overdue_count}</b></article>
      <article className="task-stat card"><span>Due this week</span><b>{summary.due_this_week_count}</b></article>
    </div>
    {error && <p className="auth-error" role="alert">{error}</p>}
    <div className="deals-toolbar card">
      <div className="search-box"><Icon name="search" /><input placeholder="Search tasks, leads, or properties..." value={query} onChange={(event) => { setQuery(event.target.value); setPage(1); }} /></div>
      <span>{loading ? "Loading tasks..." : `${total} matching task${total === 1 ? "" : "s"}`}</span>
    </div>
    {loading && !hasLoaded ? <LoadingSkeleton rows={5} /> : total === 0 ? <EmptyState icon="check" title={query ? "No matching tasks" : "No tasks yet"} description={query ? "Try another search or clear the current query." : "Create a task to keep important follow-ups moving."} actionLabel={query ? "Clear search" : user.role === "admin" ? "Create task" : undefined} onAction={() => { if (query) setQuery(""); else { setEditingTask(null); setFormOpen(true); } }} /> : <div className="task-board">
      {taskColumns.map(({ status, tone }) => <section key={status}>
        <header><div><i className={tone} /><b>{taskColumns.find((column) => column.status === status)?.label}</b><span>{status === "To do" ? summary.todo_count : status === "Accepted" ? summary.accepted_count : status === "In progress" ? summary.in_progress_count : summary.completed_count}</span></div></header>
        {tasks.filter((task) => task.status === status).map((task) => <article key={task.id} className={`task-card card ${task.status === "Completed" ? "task-done" : ""}`} onClick={() => setViewingTask(task)}>
          <div className="task-card-actions" onClick={(event) => event.stopPropagation()}>
            {user.role === "admin" && <button className="task-check" aria-label={task.status === "Completed" ? `Reopen ${task.title}` : `Mark ${task.title} complete`} onClick={() => void changeStatus(task, task.status === "Completed" ? "To do" : "Completed")}>{task.status === "Completed" ? "✓" : ""}</button>}
            <Badge tone={priorityTone[task.priority]}>{task.priority}</Badge>
            {task.is_overdue && <Badge tone="rose">Overdue</Badge>}
            {user.role === "admin" && <button className="task-edit" aria-label={`Edit ${task.title}`} onClick={() => { setEditingTask(task); setFormOpen(true); }}><Icon name="more" size={16} /></button>}
          </div>
          <h4>{task.title}</h4>
          <p>{task.lead_name || task.property_name || task.description || "No linked customer or property"}</p>
          {task.description && task.lead_name && <p className="task-description">{task.description}</p>}
          <footer><span><Icon name="calendar" size={13} />{formatDueDate(task.due_date)}</span><span>{task.assigned_to_name || "Unassigned"}</span></footer>
          {user.role === "admin"
            ? <select aria-label={`Change ${task.title} status`} value={task.status} onClick={(event) => event.stopPropagation()} onChange={(event) => void changeStatus(task, event.target.value as TaskStatus)}>
              {taskColumns.map((column) => <option key={column.status} value={column.status}>{column.label}</option>)}
            </select>
            : nextTaskStatus[task.status] && <Button secondary onClick={(event) => { event.stopPropagation(); void changeStatus(task, nextTaskStatus[task.status]!); }}>
              {nextTaskStatus[task.status] === "Accepted" ? "Accept" : nextTaskStatus[task.status] === "In progress" ? "Start" : "Complete"}
            </Button>}
        </article>)}
        {!loading && tasks.filter((task) => task.status === status).length === 0 && <div className="task-empty">No tasks in this status.</div>}
      </section>)}
    </div>}
    {total > pageSize && <div className="pagination">
      <span>Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total} tasks</span>
      <div><button disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</button><span>Page {page} of {pageCount}</span><button disabled={page >= pageCount} onClick={() => setPage((current) => Math.min(pageCount, current + 1))}>Next</button></div>
    </div>}
    {formOpen && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) { setFormOpen(false); setEditingTask(null); } }}>
      <section className="modal task-modal" role="dialog" aria-modal="true" aria-labelledby="task-form-title">
        <header><div><span className="eyebrow">{editingTask ? "UPDATE CRM TASK" : "NEW CRM TASK"}</span><h2 id="task-form-title">{editingTask ? "Edit task" : "Create task"}</h2></div><button onClick={() => { setFormOpen(false); setEditingTask(null); }} aria-label="Close task form"><Icon name="close" /></button></header>
        <form onSubmit={saveTask}>
          <div className="form-grid">
            <label className="full">Task title<input name="title" required minLength={2} maxLength={180} defaultValue={editingTask?.title || ""} /></label>
            <label>Assign to<select name="assigned_to" defaultValue={editingTask?.assigned_to || ""}><option value="">Unassigned</option>{editingTask?.assigned_to && !employees.some((employee) => employee.id === editingTask.assigned_to) && <option value={editingTask.assigned_to}>{editingTask.assigned_to_name || "Current assignee"}</option>}{employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.display_name} · {employee.email}</option>)}</select></label>
            <label>Due date<input name="due_date" type="date" defaultValue={editingTask?.due_date || ""} /></label>
            <label>Priority<select name="priority" defaultValue={editingTask?.priority || "Medium"}>{(["Low", "Medium", "High"] as TaskPriority[]).map((priority) => <option key={priority}>{priority}</option>)}</select></label>
            {editingTask && <label>Status<select name="status" defaultValue={editingTask.status}>{taskColumns.map((column) => <option key={column.status} value={column.status}>{column.label}</option>)}</select></label>}
            <label>Related lead<select name="lead_id" defaultValue={editingTask?.lead_id || ""}><option value="">No linked lead</option>{editingTask?.lead_id && !leads.some((lead) => lead.id === editingTask.lead_id) && <option value={editingTask.lead_id}>{editingTask.lead_name || "Current lead"}</option>}{leads.map((lead) => <option value={lead.id} key={lead.id}>{lead.customer_name}</option>)}</select></label>
            <label>Related property<select name="property_id" defaultValue={editingTask?.property_id || ""}><option value="">No linked property</option>{editingTask?.property_id && !crmProperties.some((property) => property.id === editingTask.property_id) && <option value={editingTask.property_id}>{editingTask.property_name || "Current property"}</option>}{crmProperties.map((property) => <option value={property.id} key={property.id}>{property.name} · {property.city}</option>)}</select></label>
            <label className="full">Description<textarea name="description" defaultValue={editingTask?.description || ""} /></label>
          </div>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <footer><Button secondary onClick={() => { setFormOpen(false); setEditingTask(null); }}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving..." : editingTask ? "Save changes" : "Create task"}</Button></footer>
        </form>
      </section>
    </div>}
    {viewingTask && <TaskDetailsDialog
      task={viewingTask}
      user={user}
      onClose={() => setViewingTask(null)}
      onTaskUpdated={(updated) => {
        setTasks((current) => current.map((task) => task.id === updated.id ? updated : task));
        setViewingTask(updated);
        onChanged();
      }}
      onEdit={user.role === "admin" ? () => {
        setEditingTask(viewingTask);
        setViewingTask(null);
        setFormOpen(true);
      } : undefined}
    />}
  </div>;
}

const communicationChannels: { id: ConversationChannel; label: string }[] = [
  { id: "live_chat", label: "Live chat" },
  { id: "telegram", label: "Telegram" },
  { id: "email", label: "Email" },
];

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).map((part) => part[0]).join("").slice(0, 2).toUpperCase() || "CU";
}

function leadDisplayName(lead: CrmLead) {
  return customerNameForDisplay(lead.customer_name, lead.source);
}

function communicationTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  const dateInKolkata = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return dateInKolkata.format(date) === dateInKolkata.format(today)
    ? new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      }).format(date)
    : new Intl.DateTimeFormat("en-IN", {
        timeZone: "Asia/Kolkata",
        month: "short",
        day: "numeric",
      }).format(date);
}

function communicationMessageTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function communicationDate(value: number) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

function formatINR(value: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

function describeConversationControlEvent(event: CrmConversationControlEvent) {
  if (event.event_type === "customer_requested_handoff") return "Customer requested human assistance.";
  if (event.event_type === "employee_takeover") return `${event.actor_name} took over the conversation.`;
  if (event.event_type === "returned_to_ai") return `${event.actor_name} returned the conversation to AI.`;
  const previous = event.previous_assignee_name || "Unassigned";
  const next = event.assignee_name || "Unassigned";
  return `${event.actor_name} reassigned the conversation from ${previous} to ${next}.`;
}

type EmailContactOption = {
  key: string;
  contact_type: "customer" | "lead";
  contact_id: string;
  name: string;
  email: string | null;
};

function ComposeEmailDialog({ onCancel, onSent }: { onCancel: () => void; onSent: (conversationId: string) => void }) {
  const [contacts, setContacts] = useState<EmailContactOption[]>([]);
  const [contactSearch, setContactSearch] = useState("");
  const [selectedContact, setSelectedContact] = useState("");
  const [recipient, setRecipient] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const requestKeyRef = useRef<{ signature: string; id: string } | null>(null);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      Promise.all([
        listLeads({ q: contactSearch.trim() || undefined, page: 1, limit: 100 }),
        listCustomers(contactSearch.trim()),
      ]).then(([leadResult, customerResult]) => {
        if (!active) return;
        const customerLeadIds = new Set(customerResult.customers
          .map((customer) => customer.primary_lead_id)
          .filter((id): id is string => Boolean(id)));
        const customerContacts = customerResult.customers.map((customer): EmailContactOption => ({
            key: `customer:${customer.id}`,
            contact_type: "customer",
            contact_id: customer.id,
            name: customer.full_name,
            email: customer.email || customer.primary_lead_email || null,
          }));
        const leadContacts = leadResult.leads
          .filter((lead) => !customerLeadIds.has(lead.id))
          .map((lead): EmailContactOption => ({
            key: `lead:${lead.id}`,
            contact_type: "lead",
            contact_id: lead.id,
            name: leadDisplayName(lead),
            email: lead.email,
          }));
        setContacts([...customerContacts, ...leadContacts]);
        setError("");
      }).catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load CRM email contacts.");
      }).finally(() => {
        if (active) setLoading(false);
      });
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [contactSearch]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const contact = contacts.find((item) => item.key === selectedContact);
    if (selectedContact && !contact) {
      setError("The selected CRM contact is no longer available. Search and select it again.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const subject = String(form.get("subject") || "").trim();
    const content = String(form.get("content") || "").trim();
    const signature = JSON.stringify([
      contact?.contact_type || "",
      contact?.contact_id || "",
      recipient.trim().toLowerCase(),
      subject,
      content,
    ]);
    if (!requestKeyRef.current || requestKeyRef.current.signature !== signature) {
      requestKeyRef.current = { signature, id: crypto.randomUUID() };
    }
    setSending(true);
    setError("");
    try {
      const result = await composeEmail({
        request_id: requestKeyRef.current.id,
        ...(contact ? {
          contact_type: contact.contact_type,
          contact_id: contact.contact_id,
        } : {}),
        recipient_email: recipient,
        subject,
        content,
      });
      onSent(result.conversation.id);
    } catch (sendError) {
      setError(sendError instanceof Error ? sendError.message : "The email could not be sent.");
    } finally {
      setSending(false);
    }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !sending) onCancel(); }}>
    <section className="modal compose-email-modal" role="dialog" aria-modal="true" aria-labelledby="compose-email-title">
      <header><div><span className="eyebrow">CRM EMAIL</span><h2 id="compose-email-title">Compose email</h2></div><button type="button" onClick={onCancel} disabled={sending} aria-label="Close email composer"><Icon name="close"/></button></header>
      <form onSubmit={(event) => void submit(event)}>
        <label>Find customer or lead<input type="search" value={contactSearch} onChange={(event) => {
          setContactSearch(event.target.value);
          setSelectedContact("");
          setRecipient("");
        }} placeholder="Search CRM contacts" /></label>
        <label>CRM contact<select value={selectedContact} onChange={(event) => {
          setSelectedContact(event.target.value);
          const option = contacts.find((item) => item.key === event.target.value);
          setRecipient(option?.email || "");
        }} disabled={loading}>
          <option value="">{loading ? "Loading contacts..." : "No CRM contact — send to address only"}</option>
          {contacts.map((contact) => <option value={contact.key} key={contact.key}>{contact.name}{contact.email ? ` · ${contact.email}` : ""}{contact.contact_type === "customer" ? " · Customer" : " · Lead"}</option>)}
        </select></label>
        <label>To<input required type="email" value={recipient} onChange={(event) => {
          setRecipient(event.target.value);
          const selected = contacts.find((item) => item.key === selectedContact);
          if (selected && (selected.email || "").trim().toLowerCase() !== event.target.value.trim().toLowerCase()) {
            setSelectedContact("");
          }
        }} placeholder="customer@example.com" /></label>
        <label>Subject<input required name="subject" maxLength={200} placeholder="Email subject" /></label>
        <label>Message<textarea required name="content" maxLength={10000} rows={7} placeholder="Write your email..." /></label>
        {error && <p className="auth-error" role="alert">{error}</p>}
        {!contacts.length && !loading && <p className="communication-state">No CRM contacts were found. You can still send to a manually entered address.</p>}
        <footer><Button secondary disabled={sending} onClick={onCancel}>Cancel</Button><Button type="submit" disabled={sending}>{sending ? "Sending..." : "Send email"}</Button></footer>
      </form>
    </section>
  </div>;
}

function RecentEmails({ user, refreshKey }: { user: CrmUser; refreshKey: number }) {
  const [emails, setEmails] = useState<CrmEmailHistoryItem[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [direction, setDirection] = useState<"" | "sent" | "received">("");
  const [status, setStatus] = useState<"" | "queued" | "sending" | "sent" | "failed" | "received">("");
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryingId, setRetryingId] = useState("");
  const [retryRefresh, setRetryRefresh] = useState(0);
  const [gmailStatus, setGmailStatus] = useState<GmailInboxStatus | null>(null);
  const [gmailStatusError, setGmailStatusError] = useState("");
  const [gmailSyncError, setGmailSyncError] = useState("");
  const [gmailSyncMessage, setGmailSyncMessage] = useState("");
  const [gmailSyncing, setGmailSyncing] = useState(false);
  const [gmailConnecting, setGmailConnecting] = useState(false);
  const [gmailDisconnecting, setGmailDisconnecting] = useState(false);
  const [readingId, setReadingId] = useState("");
  const pageSize = 30;

  useEffect(() => {
    let active = true;
    const loadStatus = () => getGmailInboxStatus().then((result) => {
      if (active) {
        setGmailStatus(result);
        setGmailStatusError("");
      }
    }).catch((statusError: unknown) => {
      if (active) setGmailStatusError(statusError instanceof Error ? statusError.message : "Gmail inbox status could not be checked.");
    });
    void loadStatus();
    const timer = window.setInterval(() => { void loadStatus(); }, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const onOAuthMessage = (event: MessageEvent) => {
      if (event.origin !== getApiOrigin() || event.data?.type !== "shinecorex:gmail-oauth") return;
      setGmailConnecting(false);
      if (event.data.success) {
        setGmailSyncMessage("Gmail connected. Inbox synchronization will run automatically.");
        void getGmailInboxStatus().then(setGmailStatus).catch(() => {});
      } else {
        setGmailSyncError("Gmail authorization did not complete. Check the OAuth setup and try again.");
      }
    };
    window.addEventListener("message", onOAuthMessage);
    return () => window.removeEventListener("message", onOAuthMessage);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(query.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const result = await listEmailHistory({
          q: search || undefined,
          direction: direction || undefined,
          status: status || undefined,
          page,
          limit: pageSize,
        });
        if (!active) return;
        setEmails(result.emails);
        setTotal(result.total);
        setSelectedId((current) => result.emails.some((item) => item.id === current)
          ? current
          : result.emails[0]?.id || "");
        setError("");
      } catch (loadError) {
        if (active) {
          const reason = loadError instanceof Error ? loadError.message : "Unknown API error.";
          setError(`Email history could not load: ${reason}`);
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    setLoading(true);
    void load();
    const timer = window.setInterval(() => { void load(); }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [direction, page, refreshKey, retryRefresh, search, status]);

  const selected = emails.find((item) => item.id === selectedId) || null;
  const retry = async (item: CrmEmailHistoryItem) => {
    setRetryingId(item.id);
    setError("");
    try {
      await retryEmailMessage(item.id);
      setRetryRefresh((value) => value + 1);
    } catch (retryError) {
      setError(retryError instanceof Error ? retryError.message : "The failed email could not be retried.");
    } finally {
      setRetryingId("");
    }
  };
  const syncInbox = async () => {
    setGmailSyncing(true);
    setGmailSyncError("");
    setGmailSyncMessage("");
    try {
      const result = await syncGmailInbox();
      const more = result.has_more ? " More inbox messages remain; sync again to continue." : "";
      setGmailSyncMessage(`Imported ${result.imported} new email${result.imported === 1 ? "" : "s"}; ${result.duplicates} already synced.${more}`);
      setRetryRefresh((value) => value + 1);
      setGmailStatus(await getGmailInboxStatus());
    } catch (syncError) {
      setGmailSyncError(syncError instanceof Error ? syncError.message : "Gmail inbox synchronization failed.");
    } finally {
      setGmailSyncing(false);
    }
  };
  const connectGmail = async () => {
    const popup = window.open("about:blank", "shinecorex-gmail-oauth", "popup,width=600,height=720");
    if (!popup) {
      setGmailSyncError("Allow pop-ups for the CRM, then select Connect Gmail again.");
      return;
    }
    setGmailConnecting(true);
    setGmailSyncError("");
    try {
      const { authorization_url } = await createGmailAuthorization();
      popup.location.assign(authorization_url);
    } catch (connectError) {
      popup.close();
      setGmailConnecting(false);
      setGmailSyncError(connectError instanceof Error ? connectError.message : "Gmail authorization could not start.");
    }
  };
  const disconnectGmail = async () => {
    if (!window.confirm("Disconnect Gmail inbox synchronization? Existing email history will remain in the CRM.")) return;
    setGmailDisconnecting(true);
    setGmailSyncError("");
    try {
      await disconnectGmailInbox();
      setGmailStatus(await getGmailInboxStatus());
      setGmailSyncMessage("Gmail inbox disconnected. Existing CRM email history was kept.");
    } catch (disconnectError) {
      setGmailSyncError(disconnectError instanceof Error ? disconnectError.message : "Gmail could not be disconnected.");
    } finally {
      setGmailDisconnecting(false);
    }
  };
  const markRead = async (item: CrmEmailHistoryItem) => {
    if (!item.is_unread || readingId) return;
    setReadingId(item.id);
    setEmails((current) => current.map((email) => email.id === item.id ? { ...email, is_unread: false } : email));
    try {
      await markEmailMessageRead(item.conversation_id, item.id);
    } catch (readError) {
      setEmails((current) => current.map((email) => email.id === item.id ? { ...email, is_unread: true } : email));
      setError(readError instanceof Error ? readError.message : "The email read status could not be updated.");
    } finally {
      setReadingId("");
    }
  };
  const downloadAttachment = async (item: CrmEmailHistoryItem, index: number) => {
    try {
      const blob = await downloadTelegramAttachment(item.conversation_id, item.id, index);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = item.attachments?.[index]?.file_name || "email-attachment";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "Email attachment could not be downloaded.");
    }
  };
  const inboxStatusMessage = gmailStatus
    ? gmailStatus.connection_status === "error"
      ? `Synchronization error${gmailStatus.last_error_code ? ` (${gmailStatus.last_error_code})` : ""}. CRM will retry automatically.`
      : gmailStatus.connected
        ? `Connected${user.role === "admin" && gmailStatus.mailbox ? ` · ${gmailStatus.mailbox}` : ""}${gmailStatus.last_synced_at ? ` · Last synced ${new Date(gmailStatus.last_synced_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST` : " · Initial synchronization pending"}.`
        : !gmailStatus.schema_ready
          ? "Gmail inbox setup is blocked until CRM database migrations 032 and 033 are present."
          : !gmailStatus.oauth_configured
            ? "Gmail is not connected. Contact your administrator."
            : "Gmail is disconnected. Connect the company inbox to start read-only synchronization."
    : gmailStatusError || "Checking Gmail inbox configuration...";
  const statusLabel = (item: CrmEmailHistoryItem) => item.direction === "received"
    ? "Received"
    : item.status === "sent" ? "Sent"
      : item.status === "failed" ? "Failed"
        : item.status === "sending" ? "Sending"
          : "Queued";
  const statusTone = (item: CrmEmailHistoryItem) => item.direction === "received" || item.status === "sent"
    ? "green"
    : item.status === "failed" ? "rose" : "amber";

  return <section className="email-history card" aria-label="Recent emails">
    <header className="email-history-header">
      <div><span className="section-kicker">COMMUNICATION HISTORY</span><h2>Recent emails</h2><p>{total} email record{total === 1 ? "" : "s"} · sorted by latest activity</p></div>
      <div className="email-inbox-status">
        <span className="email-sync-note">{inboxStatusMessage}</span>
        {user.role === "admin" && <div className="email-inbox-actions">
          {!gmailStatus?.connected
            ? <Button secondary disabled={!gmailStatus?.oauth_configured || !gmailStatus.schema_ready || gmailConnecting} onClick={() => void connectGmail()}>
              {gmailConnecting ? "Connecting..." : "Connect Gmail"}
            </Button>
            : <>
              <Button secondary disabled={!gmailStatus.sync_available || gmailSyncing} onClick={() => void syncInbox()}>
                {gmailSyncing ? "Syncing inbox..." : "Sync inbox"}
              </Button>
              <Button secondary disabled={gmailDisconnecting} onClick={() => void disconnectGmail()}>
                {gmailDisconnecting ? "Disconnecting..." : "Disconnect"}
              </Button>
            </>}
        </div>}
      </div>
    </header>
    {gmailStatusError && <p className="auth-error" role="alert">{gmailStatusError}</p>}
    {gmailSyncError && <p className="auth-error" role="alert">{gmailSyncError}</p>}
    {gmailSyncMessage && <p className="email-sync-result" role="status">{gmailSyncMessage}</p>}
    <div className="email-history-toolbar">
      <label className="search-box"><Icon name="search"/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search email, contact, employee, or subject" aria-label="Search email history"/></label>
      <label>Direction<select value={direction} onChange={(event) => { setDirection(event.target.value as typeof direction); setPage(1); }}>
        <option value="">All directions</option><option value="sent">Sent</option><option value="received">Received via webhook</option>
      </select></label>
      <label>Status<select value={status} onChange={(event) => { setStatus(event.target.value as typeof status); setPage(1); }}>
        <option value="">All statuses</option><option value="sent">Sent</option><option value="failed">Failed</option><option value="queued">Queued</option><option value="sending">Sending</option><option value="received">Received</option>
      </select></label>
    </div>
    {error && <p className="auth-error" role="alert">{error}</p>}
    <div className="email-history-grid">
      <div className="email-history-list" aria-live="polite">
        {loading && emails.length === 0 && <div className="communication-state">Loading email history...</div>}
        {!loading && emails.length === 0 && !error && <div className="communication-state">No email records match these filters.</div>}
        {emails.map((item) => <button
          type="button"
          className={`email-history-item ${selectedId === item.id ? "active" : ""}`}
          key={item.id}
          onClick={() => { setSelectedId(item.id); void markRead(item); }}
        >
          <div className="email-history-item-top">
            <b>{item.correspondent_name || item.correspondent_email || "Unknown contact"}</b>
            <time>{communicationTime(item.occurred_at)}</time>
          </div>
          <div className="email-history-subject">{item.subject || "(No subject)"}</div>
          <p>{item.preview}</p>
          <div className="email-history-item-bottom">
            <span>{item.direction === "sent" ? "Sent to" : "Received from"} {item.correspondent_email || item.correspondent_name || "unknown"}</span>
            <span className="email-history-badges">
              {item.is_unread && <Badge tone="blue">Unread</Badge>}
              <Badge tone={statusTone(item)}>{statusLabel(item)}</Badge>
            </span>
          </div>
        </button>)}
      </div>
      <article className="email-history-detail">
        {selected ? <>
          <header><div><span className="section-kicker">{selected.direction === "sent" ? "SENT EMAIL" : "RECEIVED EMAIL"}</span><h3>{selected.subject || "(No subject)"}</h3></div><Badge tone={statusTone(selected)}>{statusLabel(selected)}</Badge></header>
          <dl>
            <div><dt>{selected.direction === "sent" ? "To" : "From"}</dt><dd>{selected.correspondent_name || "Unknown"}{selected.correspondent_email ? ` · ${selected.correspondent_email}` : ""}</dd></div>
            {selected.direction === "received" && selected.recipient_email && <div><dt>Received at</dt><dd>{selected.recipient_email}</dd></div>}
            <div><dt>Customer / lead</dt><dd>{selected.customer_name || "Not linked to a CRM contact"}</dd></div>
            <div><dt>Related employee</dt><dd>{selected.employee_name || "Not assigned"}</dd></div>
            <div><dt>Date</dt><dd>{new Date(selected.occurred_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST</dd></div>
          </dl>
          <div className="email-history-content">{selected.content}</div>
          {selected.attachments?.map((attachment, index) => <button
            type="button"
            className="telegram-message-attachment"
            key={`${selected.id}-${index}`}
            onClick={() => void downloadAttachment(selected, index)}
          >
            <span>{attachment.file_name || "Email attachment"}</span>
            <small>{attachment.file_size ? `${(attachment.file_size / 1024).toFixed(0)} KB · ` : ""}Download</small>
          </button>)}
          {selected.direction === "sent" && selected.status === "failed" && (user.role === "admin" || selected.sender_id === user.id) && <footer>
            <Button disabled={retryingId === selected.id} onClick={() => void retry(selected)}>{retryingId === selected.id ? "Retrying..." : "Retry email"}</Button>
          </footer>}
        </> : <div className="communication-state">Select an email to view its full content.</div>}
      </article>
    </div>
    {total > pageSize && <div className="email-history-pagination">
      <span>Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}</span>
      <div><Button secondary disabled={page <= 1} onClick={() => setPage((value) => Math.max(1, value - 1))}>Previous</Button><span>Page {page} of {Math.ceil(total / pageSize)}</span><Button secondary disabled={page >= Math.ceil(total / pageSize)} onClick={() => setPage((value) => Math.min(Math.ceil(total / pageSize), value + 1))}>Next</Button></div>
    </div>}
  </section>;
}

function Communication({ user, initialConversationId, initialConversationChannel, setPage }: {
  user: CrmUser;
  initialConversationId: string | null;
  initialConversationChannel: ConversationChannel | null;
  setPage: (page: Page) => void;
}) {
  const [channel, setChannel] = useState<ConversationChannel>(initialConversationChannel || "live_chat");
  const [composeOpen, setComposeOpen] = useState(false);
  const [emailView, setEmailView] = useState<"recent" | "conversations">("recent");
  const [emailRefresh, setEmailRefresh] = useState(0);
  const [inboxFilter, setInboxFilter] = useState<"All" | "Unread">("All");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [assignedFilter, setAssignedFilter] = useState("");
  const [conversations, setConversations] = useState<CrmConversation[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<CrmConversation | null>(null);
  const [messages, setMessages] = useState<CrmConversationMessage[]>([]);
  const [controlEvents, setControlEvents] = useState<CrmConversationControlEvent[]>([]);
  const [employees, setEmployees] = useState<CrmEmployee[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [employeesError, setEmployeesError] = useState("");
  const [listError, setListError] = useState("");
  const [detailError, setDetailError] = useState("");
  const [actionError, setActionError] = useState("");
  const [message, setMessage] = useState("");
  const [telegramFile, setTelegramFile] = useState<File | null>(null);
  const [busy, setBusy] = useState("");
  const [listRefresh, setListRefresh] = useState(0);
  const [telegramStatus, setTelegramStatus] = useState<TelegramConfigurationStatus | null>(null);
  const [telegramChannelStatusLoading, setTelegramChannelStatusLoading] = useState(false);
  const [telegramChannelStatusError, setTelegramChannelStatusError] = useState("");
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const isNearBottomRef = useRef(true);
  const lastScrolledMessageIdRef = useRef<string | null>(null);
  const initialMessageLoadRef = useRef(true);
  const messageCursorRef = useRef<{ conversationId: string; afterId?: string } | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const telegramFileInputRef = useRef<HTMLInputElement>(null);
  const selectedIdRef = useRef<string | null>(null);
  const initialConversationHandledRef = useRef(false);
  selectedIdRef.current = selectedId;

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const atBottom = isNearBottom(container);
    isNearBottomRef.current = atBottom;
    if (atBottom) setShowJumpToLatest(false);
  };
  const scrollToLatest = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    isNearBottomRef.current = true;
    setShowJumpToLatest(false);
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  };

  useEffect(() => {
    isNearBottomRef.current = true;
    lastScrolledMessageIdRef.current = null;
    initialMessageLoadRef.current = true;
    setShowJumpToLatest(false);
  }, [selectedId, channel]);

  useEffect(() => {
    setConversations([]);
    setSelectedId(null);
    setDetail(null);
    setMessages([]);
    setControlEvents([]);
    setListError("");
    setDetailError("");
    setListLoading(true);
  }, [channel]);

  useEffect(() => {
    if (channel !== "telegram" || user.role !== "admin") return;
    let active = true;
    setTelegramChannelStatusLoading(true);
    setTelegramChannelStatusError("");
    getTelegramConfiguration()
      .then((result) => {
        if (active) setTelegramStatus(result);
      })
      .catch((error: unknown) => {
        if (active) {
          setTelegramChannelStatusError(
            error instanceof Error ? error.message : "Unable to check Telegram connection.",
          );
        }
      })
      .finally(() => {
        if (active) setTelegramChannelStatusLoading(false);
      });
    return () => { active = false; };
  }, [channel, user.role]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    setTelegramFile(null);
    if (telegramFileInputRef.current) telegramFileInputRef.current.value = "";
  }, [selectedId, channel]);

  useEffect(() => {
    if (channel === "email" && emailView === "recent") {
      setEmployees([]);
      setEmployeesError("");
      return undefined;
    }
    let active = true;
    listEmployees()
      .then((result) => {
        if (active) {
          setEmployees(result.users);
          setEmployeesError("");
        }
      })
      .catch((error: unknown) => {
        if (active) setEmployeesError(error instanceof Error ? error.message : "Unable to load employees.");
      });
    return () => { active = false; };
  }, [channel, emailView]);

  useEffect(() => {
    if (channel === "email" && emailView === "recent") {
      setListLoading(false);
      setListError("");
      return undefined;
    }
    let active = true;
    let loading = false;
    setListLoading(true);
    setListError("");
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        const result = await listConversations(channel, {
          q: search || undefined,
          status: status || undefined,
          assigned_to: assignedFilter || undefined,
        });
        if (!active) return;
        setConversations(result.conversations);
        setListError("");
        const initialConversation = initialConversationId && !initialConversationHandledRef.current
          ? result.conversations.find((item) => item.id === initialConversationId)
          : undefined;
        if (initialConversation) {
          initialConversationHandledRef.current = true;
          setSelectedId(initialConversation.id);
        } else {
          setSelectedId((current) => current && result.conversations.some((item) => item.id === current)
            ? current
            : result.conversations[0]?.id ?? null);
        }
      } catch (error) {
        if (active) {
          const label = channel === "telegram" ? "Telegram" : channel === "email" ? "Email" : "Live Chat";
          const reason = error instanceof Error ? error.message : "Unknown API error.";
          setListError(`${label} conversations could not load: ${reason}`);
        }
      } finally {
        if (active) setListLoading(false);
        loading = false;
      }
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [channel, emailView, search, status, assignedFilter, listRefresh, initialConversationId]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setMessages([]);
      setControlEvents([]);
      messageCursorRef.current = null;
      setDetailLoading(false);
      setDetailError("");
      return;
    }
    let active = true;
    let loading = false;
    let initial = true;
    setMessages([]);
    setDetail(null);
    setControlEvents([]);
    messageCursorRef.current = { conversationId: selectedId };
    setDetailLoading(true);
    setDetailError("");
    const load = async () => {
      if (loading) return;
      loading = true;
      try {
        if (initial) {
          let afterId: string | undefined;
          let result: Awaited<ReturnType<typeof listConversationMessages>> | null = null;
          const allMessages: CrmConversationMessage[] = [];
          while (true) {
            result = await listConversationMessages(selectedId, afterId, 100);
            if (!active) return;
            allMessages.push(...result.messages);
            const lastMessageId = result.messages.at(-1)?.id;
            if (!lastMessageId || lastMessageId === afterId) break;
            afterId = lastMessageId;
            if (result.messages.length < 100) break;
          }
          if (!result) return;
          messageCursorRef.current = { conversationId: selectedId, afterId };
          setDetail(result.conversation);
          setMessages(mergeConversationMessages([], allMessages));
          setControlEvents(result.control_events ?? []);
          initial = false;
          setDetailLoading(false);
        } else {
          const cursor = messageCursorRef.current;
          if (!cursor || cursor.conversationId !== selectedId) return;
          const result = await listConversationMessages(selectedId, cursor.afterId, 100);
          if (!active) return;
          const latestId = result.messages.at(-1)?.id;
          if (latestId) messageCursorRef.current = { conversationId: selectedId, afterId: latestId };
          setDetail(result.conversation);
          setMessages((current) => mergeConversationMessages(current, result.messages));
          setControlEvents(result.control_events ?? []);
        }
        setDetailError("");
      } catch (error) {
        if (active) {
          const label = channel === "telegram" ? "Telegram" : channel === "email" ? "Email" : "Live Chat";
          const reason = error instanceof Error ? error.message : "Unknown API error.";
          setDetailError(`${label} conversation messages could not load: ${reason}`);
        }
      } finally {
        if (active && initial) setDetailLoading(false);
        loading = false;
      }
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [selectedId, channel]);

  useEffect(() => {
    if (channel !== "live_chat" && channel !== "telegram") return;
    const latestMessage = messages.at(-1);
    const scrollAction = getConversationScrollAction(
      latestMessage?.id,
      lastScrolledMessageIdRef.current,
      isNearBottomRef.current,
    );
    if (scrollAction === "none" || !latestMessage) return;
    lastScrolledMessageIdRef.current = latestMessage.id;
    if (scrollAction === "show-jump") {
      initialMessageLoadRef.current = false;
      setShowJumpToLatest(true);
      return;
    }
    const behavior = initialMessageLoadRef.current ? "auto" : "smooth";
    initialMessageLoadRef.current = false;
    requestAnimationFrame(() => {
      if (lastScrolledMessageIdRef.current !== latestMessage.id) return;
      const container = messagesContainerRef.current;
      if (container) container.scrollTo({ top: container.scrollHeight, behavior });
    });
  }, [messages, channel]);

  const selected = (channel === "telegram" && detail?.id === selectedId ? detail : undefined)
    ?? conversations.find((item) => item.id === selectedId)
    ?? detail;
  const canReply = Boolean(
    selected
    && selected.control_mode === "human"
    && !selected.waiting_for_employee
    && (user.role === "admin" || selected.assigned_to === user.id),
  );
  const takeoverAction = Boolean(
    selected
    && (
      selected.control_mode !== "human"
      || selected.waiting_for_employee
      || selected.assigned_to !== user.id
    ),
  );
  const canTakeOver = Boolean(
    selected
    && (!selected.assigned_to || selected.assigned_to === user.id || user.role === "admin"),
  );
  const canReturnToAi = Boolean(
    selected
    && (
      !selected.assigned_to
      || selected.assigned_to === user.id
      || user.role === "admin"
    ),
  );
  const telegramControlAction = channel === "telegram" && selected
    ? selected.control_mode === "human" && !selected.waiting_for_employee
      ? canReturnToAi ? "return" : "unavailable"
      : "takeover"
    : null;
  const controlActionIsTakeover = channel === "telegram"
    ? telegramControlAction === "takeover"
    : takeoverAction;
  const controlActionLabel = channel === "telegram"
    ? telegramControlAction === "takeover"
      ? selected?.assigned_to && selected.assigned_to !== user.id && user.role !== "admin"
        ? selected.control_mode === "human"
          ? `Handled by ${selected.assigned_to_name || "another employee"}`
          : `Assigned to ${selected.assigned_to_name || "another employee"}`
        : "Take Over Conversation"
      : telegramControlAction === "return"
        ? "Return to AI"
        : selected?.assigned_to_name
          ? `Handled by ${selected.assigned_to_name}`
          : "Handled by another employee"
    : selected && takeoverAction
    ? selected.assigned_to && selected.assigned_to !== user.id && user.role !== "admin"
      ? selected.control_mode === "human"
        ? `Handled by ${selected.assigned_to_name || "another employee"}`
        : `Assigned to ${selected.assigned_to_name || "another employee"}`
      : "Take over conversation"
    : "Return to AI";
  const timeline = useMemo(() => [
    ...messages.map((message) => ({
      type: "message" as const,
      id: `message:${message.id}`,
      timestamp: Date.parse(message.occurred_at),
      message,
    })),
    ...controlEvents.map((event) => ({
      type: "control_event" as const,
      id: `control-event:${event.id}`,
      timestamp: Date.parse(event.created_at),
      event,
    })),
  ].sort((a, b) => a.timestamp - b.timestamp), [messages, controlEvents]);
  const visibleConversations = inboxFilter === "Unread"
    ? conversations.filter((item) => item.unread_count > 0)
    : conversations;
  const statusTone = (value: string) => {
    const normalized = value.toLowerCase();
    return normalized === "open" || normalized === "active" ? "green"
      : normalized === "closed" || normalized === "resolved" ? "rose"
        : normalized === "pending" ? "amber" : "blue";
  };
  const runAction = async (label: string, action: () => Promise<unknown>) => {
    if (!selected || busy) return;
    setBusy(label);
    setActionError("");
    try {
      await action();
      setListRefresh((value) => value + 1);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The conversation could not be updated.");
      if (label === "control") {
        setListRefresh((value) => value + 1);
      }
    } finally {
      setBusy("");
    }
  };
  const sendTelegramFile = async () => {
    if (!selected || !telegramFile || busy) return;
    if (!canReply) {
      setActionError("Take over this conversation before sending a reply.");
      return;
    }
    if (telegramFile.size > 20 * 1024 * 1024) {
      setActionError("Telegram attachments must be 20 MB or smaller.");
      return;
    }
    const conversationId = selected.id;
    const file = telegramFile;
    const caption = message.trim();
    const sentAt = Date.now();
    const optimisticId = `local-${crypto.randomUUID()}`;
    const optimisticMessage: CrmConversationMessage = {
      id: optimisticId,
      role: "employee",
      sender_id: user.id,
      sender_name: user.display_name,
      sender_profile_image_url: user.profile_image_url,
      content: caption || file.name,
      occurred_at: new Date(sentAt).toISOString(),
      delivery_status: "sending",
      metadata: {
        attachments: [{
          type: file.type.startsWith("image/") ? "photo" : "document",
          file_name: file.name,
          mime_type: file.type || "application/octet-stream",
          file_size: file.size,
        }],
      },
    };
    setMessages((current) => mergeConversationMessages(current, [optimisticMessage]));
    setMessage("");
    setBusy("send");
    setActionError("");
    try {
      const savedMessage = await sendTelegramAttachment(conversationId, file, caption);
      setTelegramFile(null);
      if (telegramFileInputRef.current) telegramFileInputRef.current.value = "";
      if (selectedIdRef.current === conversationId) {
        setMessages((current) => reconcileOptimisticMessage(current, optimisticId, savedMessage));
      }
    } catch (error) {
      const sendError = error instanceof Error ? error.message : "The Telegram attachment could not be sent.";
      if (selectedIdRef.current === conversationId) {
        setMessages((current) => current.map((item) => item.id === optimisticId
          ? { ...item, delivery_status: "failed" }
          : item));
        setActionError(sendError);
      }
    } finally {
      setBusy("");
      setListRefresh((value) => value + 1);
    }
  };

  const downloadAttachment = async (conversationId: string, item: CrmConversationMessage, index: number, fileName: string) => {
    try {
      const blob = await downloadTelegramAttachment(conversationId, item.id, index);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = fileName || "telegram-attachment";
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The attachment could not be downloaded.");
    }
  };

  const sendReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const content = message.trim();
    if (!selected || busy) return;
    if (!canReply) {
      setActionError("Take over this conversation before sending a reply.");
      return;
    }
    if (channel === "telegram" && telegramFile) {
      await sendTelegramFile();
      return;
    }
    if (!content) return;
    const conversationId = selected.id;
    const sentAt = Date.now();
    const optimisticId = `local-${crypto.randomUUID()}`;
    const optimisticMessage: CrmConversationMessage = {
      id: optimisticId,
      role: "employee",
      sender_id: user.id,
      sender_name: user.display_name,
      sender_profile_image_url: user.profile_image_url,
      content,
      occurred_at: new Date(sentAt).toISOString(),
      delivery_status: "sending",
    };
    setMessages((current) => mergeConversationMessages(current, [optimisticMessage]));
    setMessage("");
    setBusy("send");
    setActionError("");
    try {
      const savedMessage = await sendConversationMessage(conversationId, content);
      if (selectedIdRef.current === conversationId) {
        setMessages((current) => reconcileOptimisticMessage(current, optimisticId, savedMessage));
      }
      setListRefresh((value) => value + 1);
    } catch (error) {
      const sendError = error instanceof Error ? error.message : "Your reply could not be sent.";
      if (selectedIdRef.current === conversationId) {
        try {
          const latest = await listConversationMessages(conversationId);
          const persisted = latest.messages.filter((item) =>
            item.role.toLowerCase() === "employee" &&
            item.sender_name === user.display_name &&
            item.content === content &&
            new Date(item.occurred_at).getTime() >= sentAt - 10_000,
          ).at(-1);
          setMessages((current) => mergeConversationMessages(
            current.filter((item) => item.id !== optimisticId),
            persisted ? [persisted] : [{
              ...optimisticMessage,
              delivery_status: "failed",
            }],
          ));
        } catch {
          setMessages((current) => current.map((item) => item.id === optimisticId
            ? { ...item, delivery_status: "failed" }
            : item));
        }
        setActionError(sendError);
      }
    } finally {
      setBusy("");
    }
  };
  const changeAssignment = (assignedTo: string) => {
    if (!selected || user.role !== "admin") return;
    if (
      selected.assigned_to
      && selected.assigned_to !== assignedTo
      && !window.confirm("Reassign this conversation to another employee?")
    ) return;
    void runAction("assign", () => updateConversationControl(
      selected.id,
      selected.control_mode,
      assignedTo || null,
    ));
  };
  const takeOver = () => {
    if (!selected) return;
    void runAction("control", () => takeOverConversation(
      selected.id,
      selected.assigned_to || user.id,
    ));
  };
  const returnToAi = () => {
    if (!selected) return;
    void runAction("control", () => updateConversationControl(selected.id, "ai", null));
  };
  return <div className={`page comm-page comm-page--${channel}`}>
    <PageHead eyebrow="CUSTOMER WORKSPACE" title="Communication" text="Review customer history, pick up AI handoffs and draft replies."
      action={channel === "telegram" && user.role === "admin"
        ? <Button secondary onClick={() => setPage("Settings")}>Telegram bot settings</Button>
        : undefined}/>
    {channel === "email" && <div className="communication-email-toolbar card">
      <div className="communication-email-tabs" role="tablist" aria-label="Email views">
        <button type="button" role="tab" aria-selected={emailView === "recent"} className={emailView === "recent" ? "active" : ""} onClick={() => setEmailView("recent")}>Recent</button>
        <button type="button" role="tab" aria-selected={emailView === "conversations"} className={emailView === "conversations" ? "active" : ""} onClick={() => setEmailView("conversations")}>Conversations</button>
      </div>
      <div className="communication-email-actions">
        <select value={channel} onChange={(event) => setChannel(event.target.value as ConversationChannel)} aria-label="Switch communication channel">
          <option value="email">Email</option>
          <option value="live_chat">Live chat</option>
          <option value="telegram">Telegram</option>
        </select>
        <Button icon="mail" onClick={() => setComposeOpen(true)}>Compose</Button>
      </div>
    </div>}
    {channel === "email" && emailView === "recent"
      ? <RecentEmails user={user} refreshKey={emailRefresh}/>
      : <div className="chat-shell card">
      <div className="comm-channel-bar">
        {channel !== "email" && <div className="comm-channel-tabs" role="tablist" aria-label="Communication channels">
          {communicationChannels.map((item) =>
            <button
              type="button"
              role="tab"
              aria-selected={channel === item.id}
              key={item.id}
              className={channel === item.id ? "active" : ""}
              onClick={() => setChannel(item.id)}
            >
              {item.id !== "telegram" && <Icon name={item.id === "email" ? "mail" : "chat"} size={15}/>}
              {item.label}
            </button>)}
        </div>}
        <span className="comm-sync-status"><i/>Refreshes every 3s</span>
      </div>
      <aside className="conversation-list">
        <div className="conversation-head">
          <b>{channel === "email" ? "Email inbox" : channel === "telegram" ? "Telegram conversations" : "Conversations"}</b>
        </div>
        {channel === "telegram" && user.role === "admin" && (
          telegramChannelStatusLoading
            ? <div className="telegram-inbox-status" role="status">Checking Telegram connection...</div>
            : telegramChannelStatusError
              ? <div className="telegram-inbox-status error" role="alert">{telegramChannelStatusError}</div>
              : !telegramStatus?.configured
                ? <div className="telegram-inbox-status" role="status">Telegram is not connected. Configure it in Settings → Integrations → Telegram Bot.</div>
                : telegramStatus.status === "connecting"
                  ? <div className="telegram-inbox-status" role="status">Telegram bot connection is being verified.</div>
                : telegramStatus.status === "error"
                  ? <div className="telegram-inbox-status error" role="alert">Telegram needs attention. Check the bot connection settings.</div>
                  : null
        )}
        <div className="search-box"><Icon name="search"/><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search conversations" aria-label="Search conversations"/></div>
        <div className="reference-inbox-tabs">
          {channel === "email"
            ? <select value={inboxFilter} onChange={(event) => setInboxFilter(event.target.value as typeof inboxFilter)} aria-label="Filter email conversations">
              <option value="All">All email conversations</option>
              <option value="Unread">Unread ({conversations.filter((item) => item.unread_count > 0).length})</option>
            </select>
            : <>
              <button className={inboxFilter === "All" ? "active" : ""} onClick={() => setInboxFilter("All")}>All</button>
              <button className={inboxFilter === "Unread" ? "active" : ""} onClick={() => setInboxFilter("Unread")}>Unread <span>{conversations.filter((item) => item.unread_count > 0).length}</span></button>
            </>}
          <details className="conversation-filter-menu">
            <summary aria-label="Filter conversations" title="Filter conversations"><Icon name="filter" size={14}/></summary>
            <div className="conversation-filters">
              <label>Status<select value={status} onChange={(event) => setStatus(event.target.value)} aria-label="Filter by status">
                <option value="">All statuses</option><option value="open">Open</option><option value="pending">Pending</option><option value="closed">Closed</option>
              </select></label>
              <label>Assignee<select value={assignedFilter} onChange={(event) => setAssignedFilter(event.target.value)} aria-label="Filter by assignee">
                <option value="">All employees</option>{employees.map((employee) => <option value={employee.id} key={employee.id}>{employee.display_name}</option>)}
              </select></label>
            </div>
          </details>
        </div>
        <div className="conversation-results" aria-live="polite">
          {listLoading && <div className="communication-state">{conversations.length ? "Refreshing conversations..." : "Loading conversations..."}</div>}
          {listError && <div className="communication-state error" role="alert">{listError}</div>}
          {!listLoading && !listError && visibleConversations.length === 0 && <div className="communication-state">No conversations found.</div>}
          {visibleConversations.map((conversation) => <button
            type="button"
            className={`conversation ${selectedId === conversation.id ? "active" : ""}`}
            key={conversation.id}
            onClick={() => setSelectedId(conversation.id)}
          >
            <div className="online-avatar"><Avatar initials={initials(conversation.customer_name)}/></div>
            <div className="conversation-content">
              <div className="conversation-topline"><b>{conversation.customer_name}</b><time>{communicationTime(conversation.last_activity)}</time></div>
              <div className="conversation-preview">{conversation.last_message ? <ReadableData value={conversation.last_message} compact emptyText="No messages yet" /> : "No messages yet"}</div>
            </div>
            {conversation.unread_count > 0 && <span className="conversation-unread-badge" aria-label={`${conversation.unread_count} unread messages`}>{conversation.unread_count > 99 ? "99+" : conversation.unread_count}</span>}
          </button>)}
        </div>
      </aside>
      <section className="chat-window">
        {selected ? <>
          <header>
            <div className="online-avatar"><Avatar initials={initials(selected.customer_name)}/></div>
            <div><b>{selected.customer_name}</b><span>{selected.control_mode === "ai" ? "AI agent responding" : `Handled by ${selected.assigned_to_name || "your team"}`}</span></div>
            <Badge tone={selected.control_mode === "ai" ? "violet" : "blue"}>{selected.control_mode === "ai" ? "AI AGENT" : "HUMAN"}</Badge>
          </header>
          {detailError && <div className="communication-alert" role="alert">{detailError}</div>}
          <div className="messages" aria-live="polite" onScroll={handleMessagesScroll} ref={messagesContainerRef}>
            {detailLoading && <div className="communication-state">Loading messages...</div>}
            {!detailLoading && messages.length === 0 && !detailError && <div className="communication-state">No messages in this conversation yet.</div>}
            {timeline.map((item, index) => {
              const date = communicationDate(item.timestamp);
              const previousDate = index > 0 ? communicationDate(timeline[index - 1].timestamp) : "";
              const dateSeparator = date && date !== previousDate
                ? <div className="conversation-date-separator"><span>{date}</span></div>
                : null;
              if (item.type === "control_event") {
                return <Fragment key={item.id}>
                  {dateSeparator}
                  <div className="comm-history-label">
                    <span>{describeConversationControlEvent(item.event)}</span>
                    <time>{communicationMessageTime(item.event.created_at)}</time>
                  </div>
                </Fragment>;
              }
              const messageItem = item.message;
              const outgoing = messageItem.role.toLowerCase() === "employee";
              if (isStructuredDetailsUnavailable(messageItem.content)) return null;
              const deliveryStatus = messageItem.delivery_status?.toLowerCase();
              const deliveryLabel = deliveryStatus === "sending" ? "Sending"
                : deliveryStatus === "failed" ? "Failed to send"
                  : deliveryStatus === "sent" ? "Delivered" : messageItem.delivery_status;
              return <Fragment key={item.id}>
                {dateSeparator}
                <div className={`bubble ${outgoing ? "outgoing" : "incoming"}`}>
                  <div className="comm-message-meta">
                    <span className="comm-message-identity">
                      {outgoing && messageItem.sender_name && <Avatar
                        initials={initials(messageItem.sender_name)}
                        imageUrl={messageItem.sender_profile_image_url}
                        size="sm"
                      />}
                      {messageItem.sender_name && <strong className="message-sender">{messageItem.sender_name}</strong>}
                    </span>
                    <time>{communicationMessageTime(messageItem.occurred_at)}{deliveryLabel ? ` · ${deliveryLabel}` : ""}</time>
                  </div>
                  {channel === "email" && messageItem.metadata?.email && <small className="email-message-details">
                    {messageItem.role.toLowerCase() === "customer" && messageItem.metadata.email.from_email
                      ? `From ${messageItem.metadata.email.from_email} · `
                      : ""}
                    {messageItem.metadata.email.recipient ? `To ${messageItem.metadata.email.recipient} · ` : ""}
                    {messageItem.metadata.email.subject}
                  </small>}
                  <ReadableData value={messageItem.content} compact className="message-content" />
                  {messageItem.metadata?.attachments?.map((attachment, index) => <button
                    type="button"
                    className="telegram-message-attachment"
                    key={`${messageItem.id}-${index}`}
                    disabled={!attachment.file_id && !attachment.gmail_attachment_id}
                    onClick={() => void downloadAttachment(selected.id, messageItem, index, attachment.file_name || "telegram-attachment")}
                  >
                    <span>{attachment.file_name || "Telegram attachment"}</span>
                    <small>{attachment.file_size ? `${(attachment.file_size / 1024).toFixed(0)} KB · ` : ""}{attachment.file_id ? "Download" : "Unavailable"}</small>
                  </button>)}
                </div>
              </Fragment>;
            })}
          </div>
          {showJumpToLatest && <button
            type="button"
            className="communication-jump-latest"
            onClick={scrollToLatest}
          >New messages - Jump to latest</button>}
          {actionError && <div className="communication-alert" role="alert">{actionError}</div>}
          {canReply
            ? <form className="message-form" onSubmit={sendReply}>
              {channel === "telegram" && <>
                <input
                  ref={telegramFileInputRef}
                  type="file"
                  className="telegram-file-input"
                  onChange={(event) => {
                    const file = event.target.files?.[0] || null;
                    if (file && file.size > 20 * 1024 * 1024) {
                      setActionError("Telegram attachments must be 20 MB or smaller.");
                      event.target.value = "";
                      return;
                    }
                    setActionError("");
                    setTelegramFile(file);
                  }}
                  aria-label="Choose Telegram attachment"
                />
                <button
                  type="button"
                  className="telegram-attach-button"
                  onClick={() => telegramFileInputRef.current?.click()}
                  disabled={busy === "send"}
                  aria-label={telegramFile ? "Change attachment" : "Attach a file"}
                  title={telegramFile ? "Change attachment" : "Attach a file"}
                >{telegramFile ? "Change" : "Attach"}</button>
                {telegramFile && <span className="telegram-pending-file" title={telegramFile.name}>{telegramFile.name}</span>}
              </>}
              <input value={message} onChange={(event) => setMessage(event.target.value)} placeholder={channel === "email" ? "Write an email reply..." : telegramFile ? "Add an optional caption..." : "Type a message..."} aria-label={telegramFile ? "Add a caption" : "Write a reply"} disabled={busy === "send"}/>
              <button type="submit" className="send" disabled={busy === "send" || (!message.trim() && !telegramFile)}>{busy === "send" ? "Sending..." : telegramFile ? "Send file" : "Send"} <Icon name="arrow" size={14}/></button>
            </form>
            : <div className="message-takeover-bar">
              <span>{selected.control_mode === "ai"
                ? "AI is handling this conversation."
                : selected.waiting_for_employee
                  ? "Waiting for an employee to take over."
                  : `Assigned to ${selected.assigned_to_name || "another employee"}.`}</span>
              {takeoverAction && canTakeOver && <Button secondary disabled={busy !== ""} onClick={takeOver}>
                {busy === "control" ? "Taking over..." : "Take over & reply"}
              </Button>}
            </div>}
        </> : <div className="communication-empty-detail">
          {listLoading ? "Loading conversations..." : "Select a conversation to view its messages."}
        </div>}
      </section>
      <aside className="customer-panel">
        {selected ? <>
          <h4 className="customer-panel-title">Customer details</h4>
          <div className="customer-summary-card">
            <Avatar initials={initials(selected.customer_name)} size="lg"/>
            <div><h3>{selected.customer_name}</h3><Badge tone={statusTone(selected.status)}>{selected.status}</Badge></div>
          </div>
          <section className="customer-detail-card">
            <h5>Contact</h5>
            {selected.phone && <div><Icon name="phone"/><span>{selected.phone}</span></div>}
            {selected.email && <div><Icon name="mail"/><span>{selected.email}</span></div>}
            {!selected.phone && !selected.email && <p>No contact information available.</p>}
          </section>
          <section className="customer-detail-card">
            <h5>Property / Visit</h5>
            <div><Icon name="building"/><span>{selected.property_name || "No property linked"}</span></div>
          </section>
          <section className="customer-detail-card assigned-employee-card">
            <h5>Assigned employee</h5>
            <label className="assignment-select"><select value={selected.assigned_to ?? ""} onChange={(event) => changeAssignment(event.target.value)} disabled={busy !== "" || user.role !== "admin"} aria-label="Assign conversation to employee">
              <option value="">Unassigned</option>
              {selected.assigned_to && !employees.some((employee) => employee.id === selected.assigned_to) && <option value={selected.assigned_to}>{selected.assigned_to_name || "Current assignee"}</option>}
              {employees.map((employee) => <option value={employee.id} key={employee.id}>{employee.display_name}</option>)}
            </select></label>
            {employeesError && <small className="communication-inline-error" role="alert">{employeesError}</small>}
          </section>
          <Button
            secondary
            disabled={busy !== "" || (channel === "telegram"
              ? telegramControlAction === "unavailable" || (controlActionIsTakeover ? !canTakeOver : !canReturnToAi)
              : takeoverAction ? !canTakeOver : !canReturnToAi)}
            onClick={controlActionIsTakeover ? takeOver : returnToAi}
          >
            {busy === "control"
              ? channel === "telegram" ? "Updating…" : "Updating..."
              : controlActionLabel}
          </Button>
        </> : <div className="communication-state">Conversation details will appear here.</div>}
      </aside>
    </div>}
    {composeOpen && <ComposeEmailDialog onCancel={() => setComposeOpen(false)} onSent={(conversationId) => {
      setComposeOpen(false);
      setSelectedId(conversationId);
      setEmailView("recent");
      setEmailRefresh((value) => value + 1);
      setListRefresh((value) => value + 1);
    }}/>}
  </div>;
}

function Employees({ user, reloadKey, onChanged }: { user: CrmUser; reloadKey: number; onChanged: () => void }) {
  const [employees, setEmployees] = useState<CrmEmployee[]>([]);
  const [employeeSummaries, setEmployeeSummaries] = useState<TaskEmployeeSummary[]>([]);
  const [employeeSummariesLoaded, setEmployeeSummariesLoaded] = useState(false);
  const [tasks, setTasks] = useState<CrmTask[]>([]);
  const [taskSummary, setTaskSummary] = useState({ open_count: 0, todo_count: 0, accepted_count: 0, in_progress_count: 0, completed_count: 0, due_this_week_count: 0, overdue_count: 0 });
  const [taskTotal, setTaskTotal] = useState(0);
  const [taskPage, setTaskPage] = useState(1);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState(user.role === "employee" ? user.id : "");
  const [viewingTask, setViewingTask] = useState<CrmTask | null>(null);
  const [visits, setVisits] = useState<CrmSiteVisit[]>([]);
  const [deals, setDeals] = useState<CrmDeal[]>([]);
  const [loading, setLoading] = useState(true);
  const [tasksLoading, setTasksLoading] = useState(true);
  const [employeeError, setEmployeeError] = useState("");
  const [activityError, setActivityError] = useState("");
  const [taskError, setTaskError] = useState("");
  const [summaryError, setSummaryError] = useState("");
  const taskPanelRef = useRef<HTMLElementTagNameMap["section"] | null>(null);
  useEffect(() => {
    let active = true;
    setEmployeeError("");
    setActivityError("");
    if (user.role !== "admin") {
      setEmployees([]);
      setLoading(false);
      return () => { active = false; };
    }
    setLoading(true);
    void listEmployees().then((employeeResult) => {
      if (!active) return;
      const activeEmployees = employeeResult.users.filter((employee) => employee.role === "employee");
      setEmployees(activeEmployees);
      setSelectedEmployeeId((current) => current && activeEmployees.some((employee) => employee.id === current)
        ? current
        : activeEmployees[0]?.id || "");
    }).catch((issue: unknown) => {
      if (active) setEmployeeError(issue instanceof Error ? issue.message : "Unable to load employees.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    void listSiteVisits({ page: 1, limit: 100 }).then((result) => {
      if (active) setVisits(result.site_visits);
    }).catch((issue: unknown) => {
      if (active) setActivityError((current) => [current, `Site visits could not load: ${issue instanceof Error ? issue.message : "Unknown API error."}`].filter(Boolean).join(" "));
    });
    void listDeals({ page: 1, limit: 100 }).then((result) => {
      if (active) setDeals(result.deals);
    }).catch((issue: unknown) => {
      if (active) setActivityError((current) => [current, `Deals could not load: ${issue instanceof Error ? issue.message : "Unknown API error."}`].filter(Boolean).join(" "));
    });
    return () => { active = false; };
  }, [reloadKey, user.role]);

  const employeeId = user.role === "employee" ? user.id : selectedEmployeeId;
  useEffect(() => {
    let active = true;
    let requesting = false;
    const load = async (initial: boolean) => {
      if (!employeeId) {
        setTasks([]);
        setTaskTotal(0);
        setTaskSummary({ open_count: 0, todo_count: 0, accepted_count: 0, in_progress_count: 0, completed_count: 0, due_this_week_count: 0, overdue_count: 0 });
        if (initial) setTasksLoading(false);
        return;
      }
      if (requesting) return;
      requesting = true;
      if (initial) setTasksLoading(true);
      setTaskError("");
      setSummaryError("");
      const taskRequest = listTasks({ assigned_to: employeeId, page: taskPage, limit: 50 }).then((taskResult) => {
        if (!active) return;
        setTasks(taskResult.tasks);
        setTaskTotal(taskResult.total);
        setTaskSummary(taskResult.summary);
      }).catch((loadError: unknown) => {
        if (active) setTaskError(loadError instanceof Error ? loadError.message : "Unable to load assigned tasks.");
      });
      const summaryRequest = user.role === "admin"
        ? getTaskEmployeeSummaries().then((summaryResult) => {
          if (active) {
            setEmployeeSummaries(summaryResult.employees);
            setEmployeeSummariesLoaded(true);
          }
        }).catch((loadError: unknown) => {
          if (active) setSummaryError(loadError instanceof Error ? loadError.message : "Unable to load task summaries.");
        })
        : Promise.resolve();
      await Promise.all([taskRequest, summaryRequest]);
      if (active && initial) setTasksLoading(false);
      requesting = false;
    };
    void load(true);
    const timer = window.setInterval(() => { void load(false); }, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [employeeId, taskPage, user.role, reloadKey]);

  const summaryByEmployee = new Map(employeeSummaries.map((summary) => [summary.employee_id, summary]));
  const selectedEmployee = employees.find((employee) => employee.id === employeeId)
    || (user.role === "employee" ? user : null);
  const taskPageCount = Math.max(1, Math.ceil(taskTotal / 50));
  return <div className="page">
    <PageHead eyebrow={user.role === "admin" ? "YOUR TEAM" : "MY WORK"} title={user.role === "admin" ? "Employee management" : "My assigned tasks"} text={user.role === "admin" ? "Review employee workload and open each employee's live task list." : "Review your assigned CRM tasks, deadlines, and task notes."} />
    {employeeError && <p className="auth-error" role="alert">Employees could not load: {employeeError}</p>}
    {activityError && <p className="auth-error" role="alert">Employee activity is incomplete: {activityError}</p>}
    {taskError && <p className="auth-error" role="alert">Assigned tasks could not load: {taskError}</p>}
    {summaryError && <p className="auth-error" role="alert">Task summaries could not load: {summaryError}</p>}
    {user.role === "admin" && (loading
      ? <div className="card booking-empty">Loading employee activity...</div>
      : <div className="employee-grid">{employees.map((employee) => {
        const employeeSummary = summaryByEmployee.get(employee.id);
        const employeeVisits = visits.filter((visit) => visit.assigned_to === employee.id);
        const employeeDeals = deals.filter((deal) => deal.created_by === employee.id);
        const closedValue = employeeDeals.filter((deal) => deal.stage === "Won" || deal.stage === "Closed Won").reduce((sum, deal) => sum + deal.amount, 0);
        return <article className={`employee-card card ${employeeId === employee.id ? "selected" : ""}`} key={employee.id}>
          <div className="employee-top">
            {employee.profile_image_url
              ? <img className="employee-profile-image" src={employee.profile_image_url} alt={employee.display_name} />
              : <Avatar initials={employee.display_name.split(/\s+/).map((part) => part[0]).join("").slice(0, 2)} size="lg"/>}
            <span className="online-dot"/>
          </div>
          <h3>{employee.display_name}</h3>
          <p>{employee.email}</p>
          <Badge tone="blue">Property team</Badge>
          <div className="employee-stats" aria-label="Task statistics">
            <div><span>ASSIGNED</span><b>{employeeSummary?.assigned_count ?? "—"}</b></div>
            <div><span>PENDING</span><b>{employeeSummary?.pending_count ?? "—"}</b></div>
            <div><span>ACCEPTED</span><b>{employeeSummary?.accepted_count ?? "—"}</b></div>
            <div><span>IN PROGRESS</span><b>{employeeSummary?.in_progress_count ?? "—"}</b></div>
            <div><span>COMPLETED</span><b>{employeeSummary?.completed_count ?? "—"}</b></div>
            <div><span>OVERDUE</span><b>{employeeSummary?.overdue_count ?? "—"}</b></div>
          </div>
          {!employeeSummary && employeeSummariesLoaded && <p role="status">Task statistics are unavailable for this employee.</p>}
          <footer><span>{employeeVisits.length} site visit{employeeVisits.length === 1 ? "" : "s"} · {formatINR(closedValue)} won deal value</span>
            {employeeSummary?.latest_task_activity && <time>Latest task activity {communicationTime(employeeSummary.latest_task_activity)}</time>}
          </footer>
          <Button secondary onClick={() => {
            setSelectedEmployeeId(employee.id);
            setTaskPage(1);
            requestAnimationFrame(() => taskPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
          }}>View tasks</Button>
        </article>;
      })}</div>)}
    {user.role === "employee" && <div className="employee-self-card card">
      {user.profile_image_url ? <img className="employee-profile-image" src={user.profile_image_url} alt={user.display_name}/> : <Avatar initials={initials(user.display_name)} size="lg"/>}
      <div><h3>{user.display_name}</h3><span>{user.email}</span></div>
    </div>}
    <section ref={taskPanelRef} className="employee-task-panel card" tabIndex={-1}>
      <header><div><span className="section-kicker">TASK SYNCHRONIZATION</span><h2>{user.role === "admin" ? `${selectedEmployee?.display_name || "Employee"} · Assigned tasks` : "My Assigned Tasks"}</h2></div>
        {selectedEmployee && <Badge tone="blue">{taskTotal} task{taskTotal === 1 ? "" : "s"}</Badge>}
      </header>
      {selectedEmployee && <div className="task-stats employee-task-stats">
        <article className="task-stat"><span>Pending</span><b>{taskSummary.todo_count + taskSummary.accepted_count}</b></article>
        <article className="task-stat"><span>In progress</span><b>{taskSummary.in_progress_count}</b></article>
        <article className="task-stat"><span>Completed</span><b>{taskSummary.completed_count}</b></article>
        <article className="task-stat"><span>Overdue</span><b>{taskSummary.overdue_count}</b></article>
      </div>}
      {tasksLoading ? <div className="communication-state">Loading assigned tasks...</div>
        : !selectedEmployee ? <div className="communication-state">{user.role === "admin" ? "Select an employee to review their tasks." : "Your employee profile is not available."}</div>
          : tasks.length ? <div className="employee-task-list">{tasks.map((task) => <button type="button" className="employee-task-row" key={task.id} onClick={() => setViewingTask(task)}>
            <div><strong>{task.title}</strong><span>{task.customer_name || task.lead_name || task.description || "No linked customer or lead"}</span></div>
            <div className="employee-task-row-meta"><Badge tone={task.is_overdue ? "rose" : task.status === "Completed" ? "green" : task.status === "Accepted" ? "violet" : "blue"}>{taskStatusLabel(task)}</Badge><Badge tone={task.priority === "High" ? "rose" : task.priority === "Medium" ? "blue" : "green"}>{task.priority}</Badge><time>Due {formatDueDate(task.due_date)}</time></div>
          </button>)}</div>
            : <div className="communication-state">No tasks are currently assigned to this employee.</div>}
      {taskTotal > 50 && <div className="booking-pagination"><span>Showing {(taskPage - 1) * 50 + 1}–{Math.min(taskPage * 50, taskTotal)} of {taskTotal}</span><div>
        <Button secondary disabled={taskPage <= 1} onClick={() => setTaskPage((page) => Math.max(1, page - 1))}>Previous</Button><span>Page {taskPage} of {taskPageCount}</span><Button secondary disabled={taskPage >= taskPageCount} onClick={() => setTaskPage((page) => Math.min(taskPageCount, page + 1))}>Next</Button>
      </div></div>}
    </section>
    {viewingTask && <TaskDetailsDialog
      task={viewingTask}
      user={user}
      onClose={() => setViewingTask(null)}
      onTaskUpdated={(updated) => {
        setTasks((current) => current.map((task) => task.id === updated.id ? updated : task));
        setViewingTask(updated);
        onChanged();
      }}
    />}
  </div>;
}

type ActivityItem = {
  id: string;
  title: string;
  detail: string;
  timestamp: string;
  icon: IconName;
  tone: string;
  category: "Leads" | "Deals" | "Team";
};

function Activity() {
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [filter, setFilter] = useState("All activity");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    listActivity().then((result) => {
      if (!active) return;
      const mapped = result.activities.map((item): ActivityItem => ({
        id: item.id,
        title: item.action,
        detail: `${item.employee_name}${item.customer_name ? ` · ${item.customer_name}` : ""}${item.property_name ? ` · ${item.property_name}` : ""}${item.previous_status && item.new_status ? ` · ${item.previous_status} → ${item.new_status}` : ""}`,
        timestamp: item.created_at,
        icon: item.module === "tasks" ? "check" : item.module === "deals" ? "deal" : item.module === "communication" ? "chat" : "calendar",
        tone: item.module === "tasks" ? "green" : item.module === "deals" ? "blue" : "violet",
        category: item.module === "deals" ? "Deals" : item.module === "leads" ? "Leads" : "Team",
      }));
      setItems(mapped);
      setError("");
    }).catch((issue: unknown) => {
      if (active) setError(issue instanceof Error ? issue.message : "Unable to load CRM activity.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);
  const visible = items.filter((item) => filter === "All activity" || item.category === filter);
  const counts = {
    Leads: items.filter((item) => item.category === "Leads").length,
    Deals: items.filter((item) => item.category === "Deals").length,
    Team: items.filter((item) => item.category === "Team").length,
  };
  return <div className="page">
    <PageHead eyebrow="AUDIT TRAIL" title="Activity" text="A live timeline built from CRM records and persisted history." />
    {error && <p className="auth-error" role="alert">{error}</p>}
    <div className="activity-layout">
      <section className="activity-feed card">
        <div className="tabs">{["All activity", "Leads", "Deals", "Team"].map((tab) => <button key={tab} className={filter === tab ? "active" : ""} onClick={() => setFilter(tab)}>{tab}</button>)}</div>
        {loading ? <LoadingSkeleton rows={4} /> : visible.map((item) => <div className="activity-item" key={item.id}>
          <div className={`activity-icon ${item.tone}`}><Icon name={item.icon}/></div>
          <div><b>{item.title}</b><p>{item.detail}</p><span>{communicationTime(item.timestamp)}</span></div>
        </div>)}
        {!loading && visible.length === 0 && <EmptyState icon="clock" title={filter === "All activity" ? "No activity yet" : `No ${filter.toLowerCase()} activity`} description="CRM updates will appear here as your team works." actionLabel={filter === "All activity" ? undefined : "Show all activity"} onAction={() => setFilter("All activity")} />}
      </section>
      <aside className="activity-insights card">
        <span className="section-kicker">CRM ACTIVITY</span><h3>Record counts</h3>
        <div className="legend">
          <span><i className="blue"/>Lead updates <b>{counts.Leads}</b></span>
          <span><i className="green"/>Deal activity <b>{counts.Deals}</b></span>
          <span><i className="violet"/>Team activity <b>{counts.Team}</b></span>
        </div>
      </aside>
    </div>
  </div>;
}

function Reports() {
  const [period, setPeriod] = useState("90");
  const [employeeId, setEmployeeId] = useState("");
  const [employees, setEmployees] = useState<CrmEmployee[]>([]);
  const [summary, setSummary] = useState<Awaited<ReturnType<typeof getReportSummary>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all([getReportSummary(Number(period), employeeId), listEmployees()]).then(([reportResult, employeeResult]) => {
      if (!active) return;
      setSummary(reportResult);
      setEmployees(employeeResult.users);
      setError("");
    }).catch((issue: unknown) => {
      if (active) setError(issue instanceof Error ? issue.message : "Unable to load reports.");
    }).finally(() => {
      if (active) setLoading(false);
      if (active) setHasLoaded(true);
    });
    return () => { active = false; };
  }, [period, employeeId]);
  const revenue = summary?.deals.revenue || 0;
  const conversion = summary?.deals.conversion || 0;
  const topEmployees = summary?.employee_performance || [];
  const chartRows = summary?.monthly.revenue || [];
  const chartValues = chartRows.map((item) => item.revenue);
  const hasOperationalData = Boolean(summary && Object.values(summary.totals).some((value) => value > 0));
  const chartLabels = chartRows.map(({ month }) => {
    const [year, monthNumber] = month.split("-").map(Number);
    return new Date(Date.UTC(year, monthNumber - 1, 1))
      .toLocaleDateString("en-IN", { month: "short", timeZone: "UTC" })
      .toUpperCase();
  });
  return <div className="page">
    <PageHead eyebrow="BUSINESS INTELLIGENCE" title="Reports & analytics" text="CRM records, converted to Indian Rupees. Demo listings are labelled." />
    <div className="report-filter card"><div><label>REPORT PERIOD<select value={period} onChange={(event) => setPeriod(event.target.value)}><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 12 months</option></select></label><label>TEAM<select value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}><option value="">All employees</option>{employees.map((employee) => <option key={employee.id} value={employee.id}>{employee.display_name}</option>)}</select></label><label>PIPELINE<select><option>All pipelines</option></select></label></div></div>
    {error && <p className="auth-error" role="alert">{error}</p>}
    {loading && !hasLoaded ? <LoadingSkeleton rows={4} /> :
      <>
        <div className="metrics-grid">
          <Metric icon="chart" label="Won deal value" value={formatINR(revenue)} delta={`${summary?.deals.closed_won || 0} deals updated in period`} color="green"/>
          <Metric icon="deal" label="Deals won" value={String(summary?.deals.closed_won || 0)} delta={`${summary?.totals.deals || 0} in period`} color="blue"/>
          <Metric icon="users" label="Lead conversion" value={`${conversion.toFixed(1)}%`} delta={`${summary?.totals.leads || 0} leads`} color="violet"/>
          <Metric icon="building" label="Site visits" value={String(summary?.totals.site_visits || 0)} delta={`${summary?.totals.reservations || 0} reservations`} color="amber"/>
        </div>
        <div className="reports-grid">
          <RevenueChart values={chartValues} labels={chartLabels}/>
          <section className="card source-chart"><div className="section-title"><div><span className="section-kicker">CRM TOTALS</span><h3>Operational mix</h3></div></div>{hasOperationalData ? <><div className="donut large"><div><b>{summary?.totals.customers || 0}</b><span>Total customers</span></div></div><div className="legend two-col"><span><i className="blue"/>Properties incl. demos<b>{summary?.totals.properties || 0}</b></span><span><i className="amber"/>Demo properties<b>{summary?.totals.demo_properties || 0}</b></span><span><i className="violet"/>Bookings<b>{summary?.totals.site_visits || 0}</b></span><span><i className="amber"/>Reservations<b>{summary?.totals.reservations || 0}</b></span><span><i className="green"/>Tasks<b>{summary?.totals.tasks || 0}</b></span></div></> : <div className="chart-no-data"><Icon name="chart" size={20}/><span>No data yet</span></div>}</section>
        </div>
        <section className="card performance-table"><div className="section-title"><div><span className="section-kicker">TEAM PERFORMANCE</span><h3>Employee results</h3></div></div>{topEmployees.length ? <table><thead><tr><th>Employee</th><th>Bookings</th><th>Reservations</th><th>Completed tasks</th><th>Won deal value</th></tr></thead><tbody>{topEmployees.map((employee) => <tr key={employee.employee_id}><td><b>{employee.employee_name}</b></td><td>{employee.bookings}</td><td>{employee.reservations}</td><td>{employee.completed_tasks}</td><td><b>{formatINR(employee.revenue)}</b></td></tr>)}</tbody></table> : <EmptyState icon="team" title="No team results yet" description="Employee performance will appear once activity is recorded." />}</section>
      </>}
  </div>;
}

function notificationTimeInKolkata(value: string) {
  return new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function notificationDateInKolkata(value: string) {
  return new Date(value).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function notificationVisitTimeInKolkata(value: string) {
  return new Date(value).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
}

function NotificationCountdown({ notification }: { notification: CrmNotification }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (
      !notification.response_deadline_at
      || notification.acknowledged_at
      || notification.first_response_at
      || notification.response_status === "Resolved"
    ) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [notification.response_deadline_at, notification.acknowledged_at, notification.first_response_at, notification.response_status]);

  if (!notification.response_deadline_at) return null;
  if (notification.response_status === "Resolved") {
    return <span className="sla-status responded">Resolved</span>;
  }
  if (notification.acknowledged_at) {
    return <span className="sla-status responded">Acknowledged · timer stopped</span>;
  }
  if (notification.first_response_at) {
    return <span className="sla-status responded">
      Responded {notification.sla_met === false ? "after target" : "within target"} · {notificationTimeInKolkata(notification.first_response_at)} IST
    </span>;
  }
  const seconds = Math.max(0, Math.ceil((new Date(notification.response_deadline_at).getTime() - now) / 1000));
  const overdue = seconds === 0 || notification.response_status === "Overdue";
  const remaining = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return <span className={`sla-status ${overdue ? "overdue" : ""}`}>
    {overdue ? "Waiting time expired · " : "Estimated wait · "}{remaining}
  </span>;
}

function toneForNotification(kind: CrmNotification["kind"]): "blue" | "green" | "violet" {
  if (kind === "site_visit") return "violet";
  if (kind === "property_reservation") return "green";
  return "blue";
}

function SiteVisitNotificationCard({
  item,
  currentUserId,
  isAdmin = false,
  compact = false,
  feedCard = false,
  onViewDetails,
  onOpenConversation,
  onTakeOver,
  onAssign,
  onAcknowledge,
  onConfirmCallbackTime,
  onDismiss,
}: {
  item: CrmNotification;
  currentUserId: string;
  isAdmin?: boolean;
  compact?: boolean;
  feedCard?: boolean;
  onViewDetails: (item: CrmNotification) => Promise<void>;
  onOpenConversation: (conversationId: string, channel: ConversationChannel | null, notificationId?: string) => Promise<void>;
  onTakeOver: (item: CrmNotification) => Promise<void>;
  onAssign: (item: CrmNotification) => Promise<void>;
  onAcknowledge: (id: string) => Promise<void>;
  onConfirmCallbackTime: (item: CrmNotification) => Promise<void>;
  onDismiss?: (item: CrmNotification) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const isAssistance = item.kind === "customer_assistance";
  const isCustomerMessage = item.kind === "customer_message";
  const isCallbackRequest = item.kind === "callback_request";
  const channelLabel = item.kind === "site_visit" && item.visit_source === "AI Agent"
    ? "AI Agent"
    : item.channel === "telegram"
    ? "Telegram"
    : item.channel === "live_chat"
      ? "Live Chat"
      : item.channel || "Conversation";
  const otherOwner = Boolean(item.assigned_to && item.assigned_to !== currentUserId);
  const propertyLocation = (isCallbackRequest ? item.callback_location : null)
    || [item.property_location, item.property_city]
      .filter((part, index, parts) => part && parts.indexOf(part) === index)
      .join(", ") || "Location not available";
  const requestedCallbackDateTime = item.requested_callback_at
    ? `${notificationDateInKolkata(item.requested_callback_at)} at ${notificationVisitTimeInKolkata(item.requested_callback_at)}`
    : item.requested_callback_date && item.requested_callback_time
      ? `${item.requested_callback_date} at ${item.requested_callback_time}`
      : null;
  const takeOver = async () => {
    setBusy(true);
    setError("");
    try {
      await onTakeOver(item);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The request could not be assigned.");
    } finally {
      setBusy(false);
    }
  };
  const runAction = async (action: () => Promise<void>) => {
    setError("");
    try {
      await action();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The notification action could not be completed.");
    }
  };
  const markHandled = async () => {
    if (isCallbackRequest && !item.callback_confirmed_at) {
      if (!window.confirm("Confirm the call time as well?")) return;
      await onConfirmCallbackTime(item);
    }
    await onAcknowledge(item.id);
  };
  const feedStatus = item.response_status
    || (item.acknowledged_at ? "Handled" : item.assigned_to ? "Assigned" : item.read_at ? "Read" : "New");
  const feedStatusTone = feedStatus === "Overdue"
    ? "rose"
    : ["Handled", "Responded", "Resolved"].includes(feedStatus)
      ? "green"
      : "blue";
  const feedSummaryValue = (isCustomerMessage || isCallbackRequest || isAssistance)
    ? item.body || item.additional_question
    : item.property_name
      ? `${item.property_name}${item.starts_at ? ` · ${notificationDateInKolkata(item.starts_at)} at ${notificationVisitTimeInKolkata(item.starts_at)}` : ""}`
      : item.body || item.additional_question;
  const feedSummary = feedSummaryValue?.trim() === item.title.trim() ? "" : feedSummaryValue;

  if (compact) {
    const message = item.body?.trim() || item.additional_question?.trim() || item.title;
    const canTakeOver = Boolean(item.conversation_id && !otherOwner && !isCallbackRequest);
    return <article className={`site-visit-notification compact ${item.response_status === "Overdue" ? "overdue" : ""}`}>
      <header className="site-visit-notification-head">
        <div className="site-visit-notification-brand">X</div>
        <div>
          <b>{isCallbackRequest ? "CALLBACK REQUEST" : isAssistance ? "ASSISTANCE REQUEST" : isCustomerMessage ? "CUSTOMER MESSAGE" : "SITE VISIT BOOKING"}</b>
          <span>{notificationTimeInKolkata(item.created_at)} IST · {channelLabel}</span>
        </div>
        {onDismiss && <button type="button" className="site-visit-dismiss" aria-label="Dismiss notification" onClick={() => void runAction(() => onDismiss(item))}><Icon name="close"/></button>}
      </header>
      <div className="toast-customer">
        <Avatar initials={customerInitials(item.customer_name, item.channel)} size="sm"/>
        <b><CustomerName name={item.customer_name} channel={item.channel}/></b>
        {item.property_name && <span>{item.property_name}</span>}
      </div>
      <p className="toast-message">{message}</p>
      {item.response_deadline_at && <NotificationCountdown notification={item}/>}
      {error && <p className="notification-action-error" role="alert">{error}</p>}
      <footer className="site-visit-notification-actions toast-main-actions">
        <button type="button" disabled={!item.conversation_id} onClick={() => item.conversation_id && void runAction(() => onOpenConversation(item.conversation_id!, item.channel, item.id))}>Open conversation</button>
        <button type="button" className="takeover" disabled={busy || !canTakeOver} onClick={() => void takeOver()}>{busy ? "Taking over…" : "Take over"}</button>
      </footer>
      <details className="toast-more">
        <summary>More</summary>
        <div>
          <button type="button" onClick={() => void runAction(() => onViewDetails(item))}>View details</button>
          {item.conversation_id && <button type="button" onClick={() => void runAction(() => onAssign(item))}>{otherOwner ? "Reassign employee" : "Assign employee"}</button>}
          {isCallbackRequest && item.assigned_to && (isAdmin || item.assigned_to === currentUserId) && item.requested_callback_date && item.requested_callback_time && !item.callback_confirmed_at && <button type="button" onClick={() => void runAction(() => onConfirmCallbackTime(item))}>Confirm requested time</button>}
          {!item.acknowledged_at && <button type="button" onClick={() => void runAction(markHandled)}>Mark handled</button>}
        </div>
      </details>
    </article>;
  }

  if (feedCard) {
    return <article className={`notification-feed-card ${item.read_at ? "read" : "unread"}`}>
      <header>
        <Avatar initials={customerInitials(item.customer_name, item.channel)}/>
        <div className="notification-feed-card-main">
          <div className="notification-feed-card-title"><b><CustomerName name={item.customer_name} channel={item.channel}/></b><Badge tone={toneForNotification(item.kind)}>{notificationTypeLabel(item.kind)}</Badge></div>
          <span>{notificationTimeInKolkata(item.created_at)} IST · {channelLabel}</span>
        </div>
        <div className="notification-feed-card-assignee"><span>Assigned employee</span><b>{item.assigned_to_name || "Unassigned"}</b></div>
        <Badge tone={feedStatusTone}>{feedStatus}</Badge>
      </header>
      {feedSummary && <p className="notification-feed-card-summary">{feedSummary}</p>}
      <details className="notification-delivery-details">
        <summary>Delivery details</summary>
        <div>
          {item.email && <span>Email: {item.email}</span>}
          {item.phone && <span>Phone: {item.phone}</span>}
          <span>Notification status: {item.notification_state}</span>
          {isCallbackRequest && <>
            <span>Employee email: {item.employee_email_status || "Not queued"}</span>
            <span>Customer email: {item.customer_email_status || "Not queued"}</span>
            <span>Confirmation email: {item.customer_confirmation_email_status || "Not queued"}</span>
          </>}
        </div>
      </details>
      {error && <p className="notification-action-error" role="alert">{error}</p>}
      <footer className="notification-feed-card-actions">
        <button type="button" onClick={() => void runAction(() => onViewDetails(item))}>View details</button>
        {item.conversation_id && <button type="button" onClick={() => void runAction(() => onOpenConversation(item.conversation_id!, item.channel, item.id))}>Open conversation</button>}
        {item.conversation_id && <button type="button" onClick={() => void runAction(() => onAssign(item))}>{otherOwner ? "Reassign employee" : "Assign employee"}</button>}
        {isCallbackRequest && item.assigned_to && (isAdmin || item.assigned_to === currentUserId) && item.requested_callback_date && item.requested_callback_time && !item.callback_confirmed_at && (
          <button type="button" onClick={() => void runAction(() => onConfirmCallbackTime(item))}>Confirm requested time</button>
        )}
        {item.conversation_id && !otherOwner && !isCallbackRequest && <button type="button" className="takeover" disabled={busy} onClick={() => void takeOver()}>
          {busy ? "Taking over…" : "Take over"}
        </button>}
        {!item.acknowledged_at && <button type="button" onClick={() => void runAction(markHandled)}>Mark handled</button>}
      </footer>
    </article>;
  }

  return <article className={`site-visit-notification ${compact ? "compact" : ""} ${item.response_status === "Overdue" ? "overdue" : ""}`}>
    <header className="site-visit-notification-head">
      <div className="site-visit-notification-brand">X</div>
      <div>
        <b>{isCallbackRequest ? "HAVEN PHONE CALLBACK REQUEST" : isAssistance ? "NEW TEAM CHAT REQUEST" : isCustomerMessage ? "NEW CUSTOMER MESSAGE" : "NEW SITE VISIT BOOKING"}</b>
        <span>{notificationTimeInKolkata(item.created_at)} IST · {channelLabel}</span>
      </div>
      {onDismiss && <button type="button" className="site-visit-dismiss" aria-label="Dismiss notification" onClick={() => void runAction(() => onDismiss(item))}><Icon name="close"/></button>}
    </header>
    <div className="site-visit-customer">
      <Avatar initials={customerInitials(item.customer_name, item.channel)}/>
      <div>
        <b><CustomerName name={item.customer_name} channel={item.channel}/></b>
        {item.phone && <span>{item.phone}</span>}
        {item.email && <span>{item.email}</span>}
      </div>
      {item.assigned_to_name
        ? <Badge tone={item.response_status === "Overdue" ? "rose" : "green"}>{item.assigned_to_name}</Badge>
        : <i className="notification-online-dot"/>}
    </div>
    <div className="site-visit-property">
      <b>{isCallbackRequest ? "Phone callback request" : item.property_name || "Property details unavailable"}</b>
      <span><Icon name="building"/>{propertyLocation}</span>
      {isCallbackRequest && requestedCallbackDateTime && (
        <span><Icon name="clock"/>Requested callback: {requestedCallbackDateTime} IST</span>
      )}
      {item.starts_at && <>
        <span><Icon name="calendar"/>Booking date: {notificationDateInKolkata(item.starts_at)}</span>
        <span><Icon name="clock"/>Preferred visit time: {notificationVisitTimeInKolkata(item.starts_at)} IST</span>
      </>}
      {(isCustomerMessage || isCallbackRequest) && item.body && <p><strong>{isCallbackRequest ? "Callback request" : "Last message"}</strong>{item.body}</p>}
      {isCallbackRequest && item.customer_identity_conflict && (
        <span className="response-status-label">Phone and email match separate CRM customers; admin review required.</span>
      )}
      {item.additional_question && <p><strong>Customer's question</strong>{item.additional_question}</p>}
      {item.response_deadline_at && <NotificationCountdown notification={item}/>}
      {isCallbackRequest && <>
        <span className="response-status-label">Employee email submission: {item.employee_email_status || (item.assigned_to ? "not queued" : "pending assignment")}</span>
        <span className="response-status-label">Customer email submission: {item.customer_email_status || (!item.email ? "waiting for customer email" : item.assigned_to ? "not queued" : "pending assignment")}</span>
        <span className="response-status-label">Confirmation email: {item.customer_confirmation_email_status || (item.callback_confirmed_at ? "not queued" : "not confirmed")}</span>
      </>}
      <span className="response-status-label">Notification status: {item.notification_state}</span>
      {item.response_status && <span className="response-status-label">Response status: {item.response_status}</span>}
      <small>Request received {notificationTimeInKolkata(item.created_at)} IST</small>
    </div>
    {error && <p className="notification-action-error" role="alert">{error}</p>}
    <footer className="site-visit-notification-actions">
      <button type="button" onClick={() => void runAction(() => onViewDetails(item))}>View details</button>
      {item.conversation_id && <button type="button" onClick={() => void runAction(() => onOpenConversation(item.conversation_id!, item.channel, item.id))}>Open conversation</button>}
      {item.conversation_id && <button type="button" onClick={() => void runAction(() => onAssign(item))}>{otherOwner ? "Reassign employee" : "Assign employee"}</button>}
      {isCallbackRequest && item.assigned_to && (isAdmin || item.assigned_to === currentUserId) && item.requested_callback_date && item.requested_callback_time && !item.callback_confirmed_at && (
        <button type="button" onClick={() => void runAction(() => onConfirmCallbackTime(item))}>Confirm requested time</button>
      )}
      {item.conversation_id && !otherOwner && !isCallbackRequest && <button type="button" className="takeover" disabled={busy} onClick={() => void takeOver()}>
        {busy ? "Taking over…" : "Take over"}
      </button>}
      {!item.acknowledged_at && <button type="button" onClick={() => void runAction(markHandled)}>Mark handled</button>}
    </footer>
  </article>;
}

function NotificationAssignmentDialog({
  notification,
  currentUserId,
  onClose,
  onAssigned,
}: {
  notification: CrmNotification;
  currentUserId: string;
  onClose: () => void;
  onAssigned: (item: CrmNotification, assignedTo: string, reassign: boolean) => Promise<void>;
}) {
  const [employees, setEmployees] = useState<CrmEmployee[]>([]);
  const [selected, setSelected] = useState("");
  const [reassign, setReassign] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    listEmployees()
      .then((result) => setEmployees(result.users))
      .catch((issue: unknown) => setError(issue instanceof Error ? issue.message : "Unable to load employees."));
  }, []);
  const requiresReassignment = Boolean(notification.assigned_to && selected && notification.assigned_to !== selected);
  const submit = async () => {
    if (!selected || (requiresReassignment && !reassign)) return;
    setBusy(true);
    setError("");
    try {
      await onAssigned(notification, selected, reassign);
      onClose();
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The assignment could not be saved.");
    } finally {
      setBusy(false);
    }
  };
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <section className="modal notification-assignment-modal" role="dialog" aria-modal="true" aria-labelledby="notification-assignment-title">
      <header>
        <div><span className="eyebrow">CUSTOMER REQUEST</span><h2 id="notification-assignment-title">Assign employee</h2></div>
        <button type="button" onClick={onClose} disabled={busy} aria-label="Close dialog"><Icon name="close"/></button>
      </header>
      <div className="notification-assignment-summary">
        <b><CustomerName name={notification.customer_name} channel={notification.channel}/> · {notification.kind === "callback_request" ? "Phone callback" : notification.property_name || "Site visit"}</b>
        {notification.phone && <span>{notification.phone}</span>}
      </div>
      <label className="notification-assignment-label">Assign to
        <select value={selected} onChange={(event) => setSelected(event.target.value)} disabled={busy || employees.length === 0}>
          <option value="" disabled>Select an employee</option>
          {employees.map((employee) => <option value={employee.id} key={employee.id}>
            {employee.display_name}{employee.id === currentUserId ? " · You" : ""}
          </option>)}
        </select>
      </label>
      {requiresReassignment && <label className="notification-reassign-confirm">
        <input type="checkbox" checked={reassign} onChange={(event) => setReassign(event.target.checked)}/>
        Confirm reassignment from {notification.assigned_to_name || "the current employee"}
      </label>}
      {error && <p className="auth-error" role="alert">{error}</p>}
      <footer>
        <Button secondary onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => void submit()} disabled={busy || !selected || (requiresReassignment && !reassign)}>
          {busy ? "Saving…" : "Confirm assignment"}
        </Button>
      </footer>
    </section>
  </div>;
}

function SiteVisitNotificationToast({
  item,
  currentUserId,
  isAdmin,
  onViewDetails,
  onOpenConversation,
  onTakeOver,
  onAssign,
  onAcknowledge,
  onConfirmCallbackTime,
  onDismiss,
}: {
  item: CrmNotification;
  currentUserId: string;
  isAdmin: boolean;
  onViewDetails: (item: CrmNotification) => Promise<void>;
  onOpenConversation: (conversationId: string, channel: ConversationChannel | null, notificationId?: string) => Promise<void>;
  onTakeOver: (item: CrmNotification) => Promise<void>;
  onAssign: (item: CrmNotification) => Promise<void>;
  onAcknowledge: (id: string) => Promise<void>;
  onConfirmCallbackTime: (item: CrmNotification) => Promise<void>;
  onDismiss: (item: CrmNotification) => Promise<void>;
}) {
  return <div
    className="site-visit-toast"
    role="status"
    aria-live="polite"
    onPointerMove={moveToastTowardPointer}
    onPointerLeave={resetToastTilt}
  >
    <SiteVisitNotificationCard
      item={item}
      currentUserId={currentUserId}
      isAdmin={isAdmin}
      compact
      onViewDetails={onViewDetails}
      onOpenConversation={onOpenConversation}
      onTakeOver={onTakeOver}
      onAssign={onAssign}
      onAcknowledge={onAcknowledge}
      onConfirmCallbackTime={onConfirmCallbackTime}
      onDismiss={onDismiss}
    />
  </div>;
}

function moveToastTowardPointer(event: ReactPointerEvent<HTMLDivElement>) {
  if (event.pointerType === "touch") return;
  const bounds = event.currentTarget.getBoundingClientRect();
  const horizontal = (event.clientX - bounds.left) / bounds.width - 0.5;
  const vertical = (event.clientY - bounds.top) / bounds.height - 0.5;
  event.currentTarget.style.setProperty("--toast-rotate-x", `${(-vertical * 2.4).toFixed(2)}deg`);
  event.currentTarget.style.setProperty("--toast-rotate-y", `${(horizontal * 3.2).toFixed(2)}deg`);
}

function resetToastTilt(event: ReactPointerEvent<HTMLDivElement>) {
  event.currentTarget.style.setProperty("--toast-rotate-x", "0deg");
  event.currentTarget.style.setProperty("--toast-rotate-y", "0deg");
}

function ToastPresence({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const content = useRef(children);
  if (open) content.current = children;

  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return undefined;
    }
    if (!mounted) return undefined;
    setClosing(true);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, 240);
    return () => window.clearTimeout(timer);
  }, [open, mounted]);

  if (!mounted) return null;
  return <div className={`site-visit-toast-presence ${closing ? "is-exiting" : ""}`} aria-hidden={closing || undefined}>
    {content.current}
  </div>;
}

function CalendarVisitReminderToast({
  item,
  onView,
  onDismiss,
}: {
  item: CalendarItem;
  onView: () => void;
  onDismiss: () => void;
}) {
  const minutesUntilVisit = Math.max(1, Math.ceil((Date.parse(item.starts_at) - Date.now()) / 60_000));
  const visitTime = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(item.starts_at));
  const statusLabel = item.status === "Confirmed" ? "Confirmed" : "Pending";
  return <div
    className="site-visit-toast calendar-reminder-toast"
    role="status"
    aria-live="polite"
    onPointerMove={moveToastTowardPointer}
    onPointerLeave={resetToastTilt}
  >
    <article className="site-visit-notification compact calendar-reminder">
      <header className="site-visit-notification-head">
        <div className="site-visit-notification-brand">X</div>
        <div><b>UPCOMING SITE VISIT</b><span>Starts in {minutesUntilVisit} minute{minutesUntilVisit === 1 ? "" : "s"}</span></div>
        <button type="button" className="site-visit-dismiss" aria-label="Dismiss reminder" onClick={onDismiss}><Icon name="close"/></button>
      </header>
      <div className="site-visit-customer">
        <Avatar initials={(item.lead_name || item.title).split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase()}/>
        <div><b>{item.lead_name || item.title}</b><span>{item.assigned_to_name || "No employee assigned"}</span></div>
        <Badge tone={statusLabel === "Confirmed" ? "green" : "amber"}>{statusLabel}</Badge>
      </div>
      <div className="site-visit-property">
        <b>{item.property_name || "Property details unavailable"}</b>
        <span><Icon name="calendar"/>{visitTime} IST</span>
        {item.property_location && <span><Icon name="pin"/>{item.property_location}</span>}
      </div>
      <footer className="site-visit-notification-actions">
        <button type="button" className="takeover" onClick={onView}>View</button>
        <button type="button" onClick={onDismiss}>Dismiss</button>
      </footer>
    </article>
  </div>;
}

function NotificationDetailsDialog({
  item,
  error,
  currentUserId,
  isAdmin,
  onClose,
  onAcknowledge,
  onOpenConversation,
  onTakeOver,
  onAssign,
  onConfirmCallbackTime,
  onRetryCallbackEmail,
}: {
  item: CrmNotification;
  error: string;
  currentUserId: string;
  isAdmin: boolean;
  onClose: () => void;
  onAcknowledge: (id: string) => Promise<void>;
  onOpenConversation: (conversationId: string, channel: ConversationChannel | null, notificationId?: string) => Promise<void>;
  onTakeOver: (item: CrmNotification) => Promise<void>;
  onAssign: (item: CrmNotification) => Promise<void>;
  onConfirmCallbackTime: (item: CrmNotification) => Promise<void>;
  onRetryCallbackEmail: (item: CrmNotification, recipientType: "employee" | "customer" | "customer_confirmation") => Promise<void>;
}) {
  const [actionError, setActionError] = useState("");
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const runAction = async (action: () => Promise<void>) => {
    setActionError("");
    try {
      await action();
    } catch (issue) {
      setActionError(issue instanceof Error ? issue.message : "The notification action could not be completed.");
    }
  };
  const markHandled = async () => {
    if (item.kind === "callback_request" && !item.callback_confirmed_at) {
      if (!window.confirm("Confirm the call time as well?")) return;
      await onConfirmCallbackTime(item);
    }
    await onAcknowledge(item.id);
  };
  const isAssistance = item.kind === "customer_assistance";
  const callbackTimeLabel = item.requested_callback_at
    ? `${notificationDateInKolkata(item.requested_callback_at)} · ${notificationVisitTimeInKolkata(item.requested_callback_at)} IST`
    : item.requested_callback_date && item.requested_callback_time
      ? `${item.requested_callback_date} · ${item.requested_callback_time} IST`
      : null;

  return <div
    className="modal-backdrop"
    role="presentation"
    style={{ position: "fixed", inset: 0, display: "grid", placeItems: "center", padding: 16, overflow: "hidden" }}
    onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}
  >
    <section
      className="modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="notification-details-title"
      style={{ width: "min(480px, calc(100vw - 32px))", maxWidth: 480, maxHeight: "80vh", overflowY: "auto", overflowX: "hidden", boxSizing: "border-box" }}
    >
      <header>
        <div><h2 id="notification-details-title"><CustomerName name={item.customer_name} channel={item.channel}/></h2></div>
        <button type="button" onClick={onClose} aria-label="Close details"><Icon name="close"/></button>
      </header>
      <div className="booking-detail-grid" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <div><span>PROPERTY</span><b>{item.property_name || "No property selected"}</b></div>
        {item.phone && <div><span>PHONE</span><b>{item.phone}</b></div>}
        {item.email && <div><span>EMAIL</span><b>{item.email}</b></div>}
        {item.starts_at && <div><span>VISIT</span><b>{notificationDateInKolkata(item.starts_at)} · {notificationVisitTimeInKolkata(item.starts_at)} IST</b></div>}
        <div><span>ASSIGNED EMPLOYEE</span><b>{item.assigned_to_name || "Not assigned"}</b></div>
        <div><span>STATUS</span><b>{item.notification_state}</b></div>
        {item.kind === "callback_request" && callbackTimeLabel && (
          <div><span>CALLBACK TIME</span><b>{callbackTimeLabel}</b></div>
        )}
      </div>
      {(error || actionError) && <p className="notification-action-error" role="alert">{error || actionError}</p>}
      <footer>
        {item.conversation_id && <Button secondary onClick={() => void runAction(() => onOpenConversation(item.conversation_id!, item.channel, item.id))}>Open conversation</Button>}
        {item.conversation_id && <Button secondary onClick={() => void runAction(() => onAssign(item))}>Assign employee</Button>}
        {item.kind === "callback_request"
          && item.assigned_to
          && (isAdmin || item.assigned_to === currentUserId)
          && item.requested_callback_date
          && item.requested_callback_time
          && !item.callback_confirmed_at
          && <Button onClick={() => void runAction(() => onConfirmCallbackTime(item))}>Confirm requested time</Button>}
        {item.kind === "callback_request"
          && item.assigned_to
          && (isAdmin || item.assigned_to === currentUserId)
          && item.employee_email_status === "failed"
          && <Button onClick={() => void runAction(() => onRetryCallbackEmail(item, "employee"))}>Retry employee email</Button>}
        {item.kind === "callback_request"
          && item.assigned_to
          && (isAdmin || item.assigned_to === currentUserId)
          && item.customer_email_status === "failed"
          && <Button onClick={() => void runAction(() => onRetryCallbackEmail(item, "customer"))}>Retry customer email</Button>}
        {item.kind === "callback_request"
          && item.assigned_to
          && (isAdmin || item.assigned_to === currentUserId)
          && item.callback_confirmed_at
          && item.customer_confirmation_email_status === "failed"
          && <Button onClick={() => void runAction(() => onRetryCallbackEmail(item, "customer_confirmation"))}>Retry confirmation email</Button>}
        {isAssistance && item.conversation_id && <Button onClick={() => void runAction(() => onTakeOver(item))}>Take over</Button>}
        {!item.acknowledged_at && <Button secondary onClick={() => void runAction(markHandled)}>Mark handled</Button>}
        <Button secondary onClick={onClose}>Close</Button>
      </footer>
    </section>
  </div>;
}

function Notifications({
  currentUserId,
  isAdmin,
  desktopNotificationStatus,
  desktopNotificationError,
  onEnableDesktopNotifications,
  pendingNotificationCount,
  onAcknowledge,
  onViewDetails,
  onOpenConversation,
  onTakeOver,
  onAssign,
  onConfirmCallbackTime,
  soundEnabled,
  soundReady,
  soundVolume,
  soundError,
  onToggleSound,
  onVolumeChange,
  onTestSound,
}: {
  currentUserId: string;
  isAdmin: boolean;
  desktopNotificationStatus: DesktopNotificationStatus;
  desktopNotificationError: string;
  onEnableDesktopNotifications: () => void;
  pendingNotificationCount: number;
  onAcknowledge: (id: string) => Promise<void>;
  onViewDetails: (item: CrmNotification) => Promise<void>;
  onOpenConversation: (conversationId: string, channel: ConversationChannel | null, notificationId?: string) => Promise<void>;
  onTakeOver: (item: CrmNotification) => Promise<void>;
  onAssign: (item: CrmNotification) => Promise<void>;
  onConfirmCallbackTime: (item: CrmNotification) => Promise<void>;
  soundEnabled: boolean;
  soundReady: boolean;
  soundVolume: number;
  soundError: string;
  onToggleSound: (enabled: boolean) => void;
  onVolumeChange: (volume: number) => void;
  onTestSound: () => void;
}) {
  const [notifications, setNotifications] = useState<CrmNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    let loadingRequest = false;
    const load = async () => {
      if (loadingRequest) return;
      loadingRequest = true;
      try {
        const result = await listNotifications();
        if (active) {
          setNotifications(result.notifications);
          setUnreadCount(result.unread_count);
          setError("");
        }
      } catch (issue) {
        if (active) setError(issue instanceof Error ? issue.message : "Unable to load notifications.");
      } finally {
        if (active) setLoading(false);
        loadingRequest = false;
      }
    };
    void load();
    window.addEventListener("shinecorex:notifications-changed", load);
    const timer = window.setInterval(() => { void load(); }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("shinecorex:notifications-changed", load);
    };
  }, []);

  const visible = notifications.filter((item) => !unreadOnly || !item.read_at);
  const dateKey = (value: Date) => new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(value);
  const todayKey = dateKey(new Date());
  const yesterdayKey = dateKey(new Date(Date.now() - 24 * 60 * 60 * 1000));
  const groupedNotifications = [
    { label: "Today", key: todayKey },
    { label: "Yesterday", key: yesterdayKey },
    { label: "Earlier", key: "" },
  ].map((group) => ({
    ...group,
    items: visible.filter((item) => {
      const createdAt = new Date(item.created_at);
      const key = Number.isNaN(createdAt.getTime()) ? "" : dateKey(createdAt);
      return group.key ? key === group.key : key !== todayKey && key !== yesterdayKey;
    }),
  }));
  const iconFor = (kind: CrmNotification["kind"]): IconName => (
    kind === "site_visit" ? "calendar"
      : kind === "new_lead" ? "users"
        : kind === "property_reservation" ? "deal"
        : "chat"
  );
  const markRead = async (id: string) => {
    try {
      await markNotificationRead(id);
      setNotifications((current) => current.map((item) => (
        item.id === id ? { ...item, read_at: new Date().toISOString() } : item
      )));
      setUnreadCount((count) => Math.max(0, count - 1));
      setError("");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Unable to update this notification.");
    }
  };
  const markAllRead = async () => {
    try {
      await markAllNotificationsRead();
      const readAt = new Date().toISOString();
      setNotifications((current) => current.map((item) => ({ ...item, read_at: item.read_at || readAt })));
      setUnreadCount(0);
      setError("");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Unable to mark notifications as read.");
    }
  };
  const markHandled = async (id: string) => {
    try {
      await onAcknowledge(id);
      const wasUnread = notifications.some((item) => item.id === id && !item.read_at);
      setNotifications((current) => current.map((item) => item.id === id
        ? { ...item, acknowledged_at: new Date().toISOString(), read_at: item.read_at || new Date().toISOString(), notification_state: "ACKNOWLEDGED" }
        : item));
      if (wasUnread) setUnreadCount((count) => Math.max(0, count - 1));
      setError("");
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "Unable to acknowledge this notification.");
    }
  };

  return <div className="page">
    <PageHead eyebrow="STAY INFORMED" title="Notifications" text="The updates that need your attention."
      action={<div className="head-actions notification-page-actions"><DesktopNotificationControl status={desktopNotificationStatus} error={desktopNotificationError} onEnable={onEnableDesktopNotifications}/><Button secondary onClick={markAllRead} disabled={unreadCount === 0}>Mark all as read</Button></div>}/>
    {error && <p className="communication-inline-error" role="alert">{error}</p>}
    <div className="notifications-layout">
      <section className="notification-feed card">
        <div className="notification-feed-count">Showing latest {notifications.length}</div>
        <div className="tabs">
          <button className={!unreadOnly ? "active" : ""} onClick={() => setUnreadOnly(false)}>
            All <span>{notifications.length}</span>
          </button>
          <button className={unreadOnly ? "active" : ""} onClick={() => setUnreadOnly(true)}>
            Unread <span>{unreadCount}</span>
          </button>
        </div>
        {loading && <LoadingSkeleton rows={4} />}
        {!loading && visible.length === 0 && !error && (
          <EmptyState icon="bell" title={unreadOnly ? "You're all caught up" : "No notifications yet"} description={unreadOnly ? "There are no unread requests waiting for you." : "New customer and team updates will appear here."} actionLabel={unreadOnly ? "View all notifications" : undefined} onAction={() => setUnreadOnly(false)} />
        )}
        <div className={`notification-feed-list ${loading ? "" : "is-loaded"}`}>
          {groupedNotifications.map((group) => group.items.length > 0 && <section className="notification-day-group" key={group.label}>
            <h3>{group.label}<span>{group.items.length}</span></h3>
            {group.items.map((item) => item.kind === "site_visit" || item.kind === "customer_assistance" || item.kind === "customer_message" || item.kind === "callback_request"
              ? <SiteVisitNotificationCard
                  key={item.id}
                  item={item}
                  currentUserId={currentUserId}
                  isAdmin={isAdmin}
                  feedCard
                  onViewDetails={async (selected) => {
                    await onViewDetails(selected);
                    setNotifications((current) => current.map((item) => (
                      item.id === selected.id ? {
                        ...item,
                        viewed_at: item.viewed_at || new Date().toISOString(),
                        notification_state: item.acknowledged_at ? "ACKNOWLEDGED" : item.assigned_to ? "ASSIGNED" : "VIEWED",
                      } : item
                    )));
                  }}
                  onOpenConversation={onOpenConversation}
                  onTakeOver={onTakeOver}
                  onAssign={onAssign}
                  onAcknowledge={onAcknowledge}
                  onConfirmCallbackTime={onConfirmCallbackTime}
                />
              : <article className={`notification-feed-card ${item.read_at ? "read" : "unread"}`} key={item.id}>
                  <header>
                    <div className={`activity-icon ${toneForNotification(item.kind)}`}><Icon name={iconFor(item.kind)}/></div>
                    <div className="notification-feed-card-main">
                      <div className="notification-feed-card-title"><b>{item.customer_name || "CRM activity"}</b><Badge tone={toneForNotification(item.kind)}>{notificationTypeLabel(item.kind)}</Badge></div>
                      <span>{notificationTimeInKolkata(item.created_at)} IST</span>
                    </div>
                    <div className="notification-feed-card-assignee"><span>Assigned employee</span><b>{item.assigned_to_name || "Unassigned"}</b></div>
                    <Badge tone={item.response_status === "Overdue" ? "rose" : item.acknowledged_at ? "green" : "blue"}>{item.response_status || (item.acknowledged_at ? "Handled" : item.read_at ? "Read" : "New")}</Badge>
                  </header>
                  {item.body && item.body !== item.title && <p className="notification-feed-card-summary"><ReadableData value={item.body}/></p>}
                  <details className="notification-delivery-details">
                    <summary>Delivery details</summary>
                    <div><span>Email: {item.email || "Not provided"}</span><span>Notification status: {item.notification_state}</span></div>
                  </details>
                  <footer className="notification-feed-card-actions">
                    {!item.read_at && <button type="button" onClick={() => void markRead(item.id)}>Mark as read</button>}
                    {!item.acknowledged_at && <button type="button" onClick={() => void markHandled(item.id)}>Mark handled</button>}
                  </footer>
                </article>)}
          </section>)}
        </div>
      </section>
      <aside className="card notification-prefs">
        <span className="section-kicker">CRM ACTIVITY</span>
        <h3>Alert preferences</h3>
        <div className="sound-status"><Icon name="bell"/><div><b>{pendingNotificationCount} pending · {unreadCount} unread</b><span>Live CRM events · refreshes every 3 seconds</span></div><i/></div>
        <p>New customer assistance and site visit requests appear here. SLA timers use the saved CRM deadline and continue after refresh.</p>
        <div className="notification-preference">
          <div><b>Notification sound</b><span>{soundReady ? "Ready on this device" : "Enable audio after an employee interaction"}</span></div>
          <label className="toggle"><input type="checkbox" checked={soundEnabled} onChange={(event) => onToggleSound(event.target.checked)}/><i/></label>
        </div>
        <label className="notification-volume">Sound volume <span>{soundVolume}%</span>
          <input type="range" min="0" max="100" value={soundVolume} onChange={(event) => onVolumeChange(Number(event.target.value))}/>
        </label>
        <button type="button" className="notification-test-sound" onClick={onTestSound}>
          <Icon name="bell"/>{soundReady ? "Test notification sound" : "Enable sound"}
        </button>
        {soundError && <p className="notification-action-error" role="alert">{soundError}</p>}
      </aside>
    </div>
  </div>;
}

function TelegramIntegration({ isAdmin }: { isAdmin: boolean }) {
  const [status, setStatus] = useState<TelegramConfigurationStatus | null>(null);
  const [webhook, setWebhook] = useState<TelegramWebhookStatus | null>(null);
  const [testSessionId, setTestSessionId] = useState("");
  const [testSession, setTestSession] = useState<TelegramTestSession | null>(null);
  const [testEnrollmentLink, setTestEnrollmentLink] = useState("");
  const [token, setToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refreshStatus = async () => {
    setStatus(await getTelegramConfiguration());
  };

  useEffect(() => {
    let active = true;
    getTelegramConfiguration()
      .then((result) => {
        if (active) setStatus(result);
      })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load Telegram settings.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const connect = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token.trim() || busy) return;
    setBusy("connect");
    setError("");
    setNotice("");
    try {
      const result = await connectTelegramBot(token.trim());
      setStatus(result);
      setWebhook({ registered: true, url: "", pending_update_count: 0, last_error: null });
      setToken("");
      setNotice("Bot connected and Telegram confirmed the registered webhook.");
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : "Telegram bot connection failed.");
      try {
        await refreshStatus();
      } catch (refreshError) {
        console.error("Could not refresh Telegram configuration after a failed connection.", refreshError);
      }
    } finally {
      setBusy("");
    }
  };

  const testConnection = async () => {
    if (busy) return;
    setBusy("test");
    setError("");
    setNotice("");
    try {
      const result = await testTelegramBot();
      const current = await getTelegramConfiguration();
      setStatus({
        ...current,
        status: "connected",
        bot_id: result.bot_id,
        bot_username: result.bot_username,
        bot_name: result.bot_name,
        last_verified_at: result.last_verified_at,
      });
      setNotice(`Telegram API connection verified for ${result.bot_username ? `@${result.bot_username}` : result.bot_name} (ID ${result.bot_id}).`);
    } catch (testError) {
      setError(testError instanceof Error ? testError.message : "Telegram connection test failed.");
      try {
        await refreshStatus();
      } catch (refreshError) {
        console.error("Could not refresh Telegram configuration after a failed connection test.", refreshError);
      }
    } finally {
      setBusy("");
    }
  };

  const registerWebhook = async () => {
    if (busy) return;
    setBusy("register");
    setError("");
    setNotice("");
    try {
      const result = await registerTelegramWebhook();
      setWebhook(result);
      setStatus(await getTelegramConfiguration());
      setNotice(`Webhook registered and verified. ${result.pending_update_count} pending update${result.pending_update_count === 1 ? "" : "s"}.`);
    } catch (registerError) {
      setWebhook({ registered: false, url: "", pending_update_count: 0, last_error: registerError instanceof Error ? registerError.message : "Webhook registration failed." });
      setError(registerError instanceof Error ? registerError.message : "Telegram webhook registration failed.");
      try {
        await refreshStatus();
      } catch (refreshError) {
        console.error("Could not refresh Telegram configuration after webhook registration failed.", refreshError);
      }
    } finally {
      setBusy("");
    }
  };

  const verifyWebhook = async () => {
    if (busy) return;
    setBusy("verify");
    setError("");
    setNotice("");
    try {
      const result = await verifyTelegramWebhook();
      setWebhook(result);
      setStatus(await getTelegramConfiguration());
      setNotice(`Telegram confirms the configured webhook. ${result.pending_update_count} pending update${result.pending_update_count === 1 ? "" : "s"}.`);
    } catch (verifyError) {
      setWebhook({ registered: false, url: "", pending_update_count: 0, last_error: verifyError instanceof Error ? verifyError.message : "Webhook verification failed." });
      setError(verifyError instanceof Error ? verifyError.message : "Telegram webhook verification failed.");
      try {
        await refreshStatus();
      } catch (refreshError) {
        console.error("Could not refresh Telegram configuration after webhook verification failed.", refreshError);
      }
    } finally {
      setBusy("");
    }
  };

  const createTestEnrollment = async () => {
    if (busy || !status?.configured) return;
    setBusy("test-session-create");
    setError("");
    setNotice("");
    try {
      const verifiedBot = await testTelegramBot();
      const botUsername = verifiedBot.bot_username?.trim().replace(/^@/, "");
      if (!botUsername) throw new Error("Telegram did not return a bot username; no test link was created.");
      if (!window.confirm(`Create a one-time private test link for @${botUsername}?`)) return;
      const enrollment = await createTelegramTestSession(botUsername);
      setTestSessionId(enrollment.id);
      setTestEnrollmentLink(enrollment.enrollment_link);
      setTestSession(null);
      setNotice(`One-time enrollment link created for @${botUsername}. It expires ${formatTimestamp(enrollment.enrollment_expires_at)}.`);
    } catch (sessionError) {
      setError(sessionError instanceof Error ? sessionError.message : "The private Telegram test link could not be created.");
    } finally {
      setBusy("");
    }
  };

  const refreshTestSession = async () => {
    if (!testSessionId || busy) return;
    setBusy("test-session-refresh");
    setError("");
    setNotice("");
    try {
      setTestSession(await getTelegramTestSession(testSessionId));
      setNotice("Private test-session status refreshed.");
    } catch (sessionError) {
      setError(sessionError instanceof Error ? sessionError.message : "The private Telegram test-session status could not be refreshed.");
    } finally {
      setBusy("");
    }
  };

  const copyTestEnrollmentLink = async () => {
    if (!testEnrollmentLink) return;
    setError("");
    try {
      await navigator.clipboard.writeText(testEnrollmentLink);
      setNotice("One-time test link copied. Share it only with the dedicated private test account.");
    } catch {
      setError("The test link could not be copied. Select and copy the link manually.");
    }
  };

  const disconnect = async () => {
    if (busy || !window.confirm("Disconnect the Telegram bot from this CRM workspace?")) return;
    setBusy("disconnect");
    setError("");
    setNotice("");
    try {
      setStatus(await disconnectTelegramBot());
      setWebhook(null);
      setToken("");
      setNotice("Telegram bot disconnected.");
    } catch (disconnectError) {
      setError(disconnectError instanceof Error ? disconnectError.message : "Telegram bot could not be disconnected.");
    } finally {
      setBusy("");
    }
  };

  const formatTimestamp = (value: string | null | undefined) => {
    if (!value) return "Not yet";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "Unavailable" : date.toLocaleString();
  };
  const connected = status?.status === "connected";
  const webhookLabel = webhook
    ? webhook.registered ? "Verified" : "Needs attention"
    : status?.last_error_code?.includes("WEBHOOK") ? "Needs attention" : "Not checked";

  return <section className="telegram-integration-card card" aria-labelledby="telegram-integration-title">
    <header>
      <div className="telegram-integration-heading">
        <span className="telegram-integration-icon"><Icon name="chat"/></span>
        <div><h3 id="telegram-integration-title">Telegram Bot</h3><p>Connect Telegram updates to the CRM communication inbox.</p></div>
      </div>
      {!loading && <Badge tone={connected ? "green" : status?.status === "error" ? "rose" : "amber"}>
        {connected ? "Connected" : status?.status === "error" ? "Needs attention" : status?.source === "environment" ? "Server configured" : "Disconnected"}
      </Badge>}
    </header>
    {loading ? <div className="telegram-integration-state" role="status">Loading Telegram configuration...</div> : <>
      {status?.configured && <div className="telegram-integration-details">
        <div><span>Bot</span><b>{status.bot_name || "Identity not verified"}{status.bot_username ? ` · @${status.bot_username}` : ""}</b></div>
        <div><span>Bot ID</span><b>{status.bot_id || "Not verified"}</b></div>
        <div><span>Webhook</span><b>{webhookLabel}</b></div>
        <div><span>Last successful connection</span><b>{formatTimestamp(status.last_verified_at)}</b></div>
        <div><span>Last incoming message</span><b>{formatTimestamp(status.last_incoming_message_at)}</b></div>
        {status.masked_token && <div><span>Saved token</span><b>{status.masked_token}</b></div>}
      </div>}
      {status?.last_error_code && <p className="telegram-integration-hint">Last recorded integration error: {status.last_error_code}</p>}
      {!status?.can_connect && status?.source !== "environment" && <p className="telegram-integration-hint">The backend needs a public HTTPS webhook URL and a 32-byte hexadecimal encryption key before a bot can be connected.</p>}
      {status?.source === "environment" && <p className="telegram-integration-hint">This bot is managed by backend environment settings. Credential changes and disconnect are controlled by the server configuration.</p>}
      {error && <p className="telegram-integration-message error" role="alert">{error}</p>}
      {notice && <p className="telegram-integration-message success" role="status">{notice}</p>}
      {isAdmin && status?.configured && <div className="telegram-test-session">
        <h4>Private test chat enrollment</h4>
        <p>Create a short-lived, one-use link for the verified bot. Only open it from a dedicated private test account, not a customer conversation.</p>
        <div className="telegram-integration-actions">
          <Button secondary disabled={busy !== ""} onClick={() => void createTestEnrollment()}>
            {busy === "test-session-create" ? "Verifying bot..." : "Create private test link"}
          </Button>
          {testSessionId && <Button secondary disabled={busy !== ""} onClick={() => void refreshTestSession()}>
            {busy === "test-session-refresh" ? "Refreshing..." : "Refresh session status"}
          </Button>}
          {testEnrollmentLink && <button type="button" className="telegram-test-copy" onClick={() => void copyTestEnrollmentLink()}>Copy one-time link</button>}
        </div>
        {testEnrollmentLink && <label className="telegram-test-link">One-time private enrollment link
          <input readOnly value={testEnrollmentLink} aria-label="One-time private Telegram enrollment link" onFocus={(event) => event.currentTarget.select()} />
        </label>}
        {testSessionId && <div className="telegram-test-status" role="status">
          <span>Session status</span><b>{testSession?.status || "Pending — refresh after opening the link from the private test account"}</b>
          {testSession && <><span>Bot</span><b>@{testSession.bot_username}</b>
            <span>Session expiry</span><b>{formatTimestamp(testSession.expires_at || testSession.enrollment_expires_at)}</b></>}
        </div>}
      </div>}
      {status?.source !== "environment" && <form className="telegram-connect-form" onSubmit={(event) => void connect(event)}>
        <label>Bot token
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="new-password"
            spellCheck={false}
            placeholder={status?.configured ? "Enter only to replace the connected bot" : "Enter your Telegram bot token"}
            aria-label="Telegram bot token"
            required
          />
          <small>The token is sent to the CRM backend over the authenticated connection and is never returned to the browser.</small>
        </label>
        <Button type="submit" disabled={!status?.can_connect || !token.trim() || busy !== ""}>
          {busy === "connect" ? "Connecting..." : status?.configured ? "Replace bot" : "Connect bot"}
        </Button>
      </form>}
      <div className="telegram-integration-actions">
        <Button secondary disabled={!status?.configured || busy !== ""} onClick={() => void testConnection()}>
          {busy === "test" ? "Testing..." : "Test connection"}
        </Button>
        <Button secondary disabled={!status?.configured || busy !== ""} onClick={() => void registerWebhook()}>
          {busy === "register" ? "Registering..." : "Register webhook"}
        </Button>
        <Button secondary disabled={!status?.configured || busy !== ""} onClick={() => void verifyWebhook()}>
          {busy === "verify" ? "Verifying..." : "Verify webhook"}
        </Button>
        {status?.source === "crm" && <Button secondary disabled={busy !== ""} onClick={() => void disconnect()}>
          {busy === "disconnect" ? "Disconnecting..." : "Disconnect bot"}
        </Button>}
      </div>
    </>}
  </section>;
}

function Settings({
  dark,
  setDark,
  employee,
  user,
  soundEnabled,
  soundReady,
  soundVolume,
  soundError,
  onToggleSound,
  onVolumeChange,
  onTestSound,
}: {
  dark: boolean;
  setDark: (value: boolean) => void;
  employee: boolean;
  user: CrmUser;
  soundEnabled: boolean;
  soundReady: boolean;
  soundVolume: number;
  soundError: string;
  onToggleSound: (enabled: boolean) => void;
  onVolumeChange: (volume: number) => void;
  onTestSound: () => void;
}) {
  const sections = ["Company profile", "My profile", "User management", "Roles & permissions", "Notifications", "Appearance", "Security", "Integrations"];
  const [section,setSection] = useState("Company profile");
  const [saved,setSaved] = useState(false);
  const save = () => { setSaved(true); window.setTimeout(() => setSaved(false), 2500); };
  const iconFor = (item: string): IconName => item === "Appearance" ? "sun" : item === "Notifications" ? "bell" : item === "Security" || item === "Integrations" ? "settings" : item === "User management" ? "team" : item === "My profile" ? "team" : "building";

  return <div className="page">
    <PageHead eyebrow="WORKSPACE" title="Settings" text="Control how shinecoreX works for your team." />
    <div className="settings-layout">
      <aside className="settings-nav card">{sections.map((item) => <button key={item} className={section === item ? "active" : ""} onClick={() => setSection(item)}><Icon name={iconFor(item)} />{item}<Icon name="arrow" size={14} /></button>)}</aside>
      <section className="settings-content card">
        <span className="section-kicker">{section.toUpperCase()}</span><h2>{section}</h2><p>Manage your {section.toLowerCase()} preferences for this workspace.</p>
        {section === "Integrations" ? <TelegramIntegration isAdmin={user.role === "admin"}/> :
        section === "Appearance" ? <><div className="setting-group"><h3>Color theme</h3><div className="theme-cards"><button className={!dark ? "active" : ""} onClick={() => setDark(false)}><div className="theme-preview light-preview"><i /><span /><span /></div><b>Light</b></button><button className={dark ? "active" : ""} onClick={() => setDark(true)}><div className="theme-preview dark-preview"><i /><span /><span /></div><b>Dark</b></button></div></div><div className="setting-row"><div><b>Compact navigation</b><span>Show icons only in the sidebar</span></div><label className="toggle"><input type="checkbox" /><i /></label></div></> :
        section === "Roles & permissions" ? <div className="member-list"><div className="member-row"><Avatar initials={user.display_name.split(" ").map((part) => part[0]).join("").slice(0, 2)} /><div><b>{user.display_name}</b><span>{user.email}</span></div><Badge tone="green">{user.role}</Badge></div><p>Role assignments and permission management are not available in the current API.</p></div> :
        section === "User management" ? <div className="member-list"><div className="member-row"><Avatar initials={user.display_name.split(" ").map((part) => part[0]).join("").slice(0, 2)} /><div><b>{user.display_name}</b><span>{user.email}</span></div><Badge tone="green">Signed in</Badge></div><p>User invitations and role changes are not available in the current API.</p></div> :
        section === "Notifications" ? <><div className="settings-options">{[["New lead assigned","When a new lead is added or assigned to you."],["Booking updates","Confirmation, reschedule and cancellation changes."],["Customer messages","New messages in chat, email and Telegram."],["Task reminders","Upcoming deadlines and overdue tasks."],["Daily activity summary","A concise team and pipeline recap each morning."]].map(([label,description]) => <div className="setting-row" key={label}><div><b>{label}</b><span>{description}</span></div><label className="toggle"><input type="checkbox" defaultChecked /><i /></label></div>)}</div><div className="site-visit-alert-settings"><h3>Site visit and customer assistance alerts</h3><div className="setting-row"><div><b>Notification sound</b><span>{soundReady ? "Audio is enabled on this device." : "Use Enable sound to allow browser audio."}</span></div><label className="toggle"><input type="checkbox" checked={soundEnabled} onChange={(event) => onToggleSound(event.target.checked)} /><i /></label></div><label className="notification-volume">Sound volume <span>{soundVolume}%</span><input type="range" min="0" max="100" value={soundVolume} onChange={(event) => onVolumeChange(Number(event.target.value))} /></label><button type="button" className="notification-test-sound" onClick={onTestSound}><Icon name="bell"/>{soundReady ? "Test notification sound" : "Enable sound"}</button>{soundError && <p className="notification-action-error" role="alert">{soundError}</p>}</div></> :
        section === "Security" ? <><div className="settings-options"><div className="setting-row"><div><b>Two-step verification</b><span>Require an extra verification step at sign-in.</span></div><label className="toggle"><input type="checkbox" defaultChecked /><i /></label></div><div className="setting-row"><div><b>New device alerts</b><span>Notify workspace admins about unfamiliar sign-ins.</span></div><label className="toggle"><input type="checkbox" defaultChecked /><i /></label></div></div><div className="form-grid security-fields"><label>Session timeout<select defaultValue="8 hours"><option>1 hour</option><option>4 hours</option><option>8 hours</option><option>24 hours</option></select></label><label>Password policy<select defaultValue="Strong"><option>Standard</option><option>Strong</option><option>Very strong</option></select></label></div></> :
        section === "My profile" ? <div className="form-grid"><label>Full name<input readOnly value={user.display_name} /></label><label>Work email<input type="email" readOnly value={user.email} /></label><label>Role<input readOnly value={user.role} /></label></div> :
        <><div className="company-upload"><Brand compact /><div><b>shinecoreX Properties</b><span>Original company logo</span></div><Button secondary>Change logo</Button></div><div className="form-grid"><label>Company name<input defaultValue="shinecoreX Properties" /></label><label>Workspace URL<input defaultValue="app.shinecorex.com" /></label><label>Business email<input defaultValue="hello@shinecorex.com" /></label><label>Phone number<input defaultValue="+1 415 555 0142" /></label><label className="full">Business address<input defaultValue="180 Montgomery Street, San Francisco, CA" /></label></div></>}
        {!["Appearance", "Roles & permissions", "User management", "My profile", "Integrations"].includes(section) && <div className="settings-save"><Button onClick={save}>{saved ? "Changes saved" : "Save changes"}</Button></div>}
      </section>
    </div>
  </div>;
}

function PageHead({ eyebrow,title,text,action }: { eyebrow:string;title:string;text:string;action?:ReactNode }){
 return <div className="page-head"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{text}</p></div>{action&&<div className="head-actions">{action}</div>}</div>
}

function Modal({ type, close, onCreated, properties, property }: {
  type: "lead" | "property" | "editProperty";
  close: () => void;
  onCreated: () => void;
  properties: CrmProperty[];
  property?: CrmProperty;
}) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const editing = type === "editProperty";
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) || "").trim();
    try {
      if (type === "lead") {
        await apiRequest("/leads", {
          method: "POST",
          body: JSON.stringify({
            customer_name: text("customer_name"),
            phone: text("phone"),
            email: text("email") || undefined,
            property_id: text("property_id") || undefined,
            source: text("source"),
            budget: text("budget") ? Number(text("budget")) : undefined,
            notes: text("notes"),
          }),
        });
      } else {
        if (editing && !property) throw new Error("The property to edit could not be found.");
        const path = editing && property ? `/properties/${encodeURIComponent(property.id)}` : "/properties";
        await apiRequest(path, {
          method: editing ? "PATCH" : "POST",
          body: JSON.stringify({
            name: text("name"),
            property_type: text("property_type"),
            transaction_type: text("transaction_type"),
            location: text("location"),
            city: text("city"),
            full_address: text("full_address"),
            price: Number(text("price")),
            bhk: text("bhk") ? Number(text("bhk")) : null,
            bedrooms: text("bedrooms") ? Number(text("bedrooms")) : null,
            bathrooms: text("bathrooms") ? Number(text("bathrooms")) : null,
            square_feet: text("square_feet") ? Number(text("square_feet")) : null,
            description: text("description"),
            amenities: text("amenities").split(",").map((value) => value.trim()).filter(Boolean),
            furnishing: text("furnishing"),
            availability: text("availability"),
          }),
        });
      }
      onCreated();
      close();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "The record could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  return <div className="modal-backdrop"><div className="modal"><header><div><span className="eyebrow">{type === "lead" ? "CREATE NEW" : editing ? "UPDATE LISTING" : "CREATE NEW"}</span><h2>{type === "lead" ? "Add a lead" : editing ? "Edit property" : "Add a property"}</h2></div><button onClick={close} disabled={saving} aria-label="Close dialog"><Icon name="close"/></button></header><form onSubmit={submit}><div className="form-grid">{type === "lead" ? <><label>Full name<input name="customer_name" required minLength={2} placeholder="Customer name"/></label><label>Email address<input name="email" type="email" placeholder="name@email.com"/></label><label>Phone number<input name="phone" required placeholder="+91 00000 00000"/></label><label>Lead source<select name="source"><option>CRM</option><option>AI Agent</option><option>Website</option><option>Referral</option><option>Social media</option><option>Property portal</option></select></label><label>Interested property<select name="property_id" defaultValue=""><option value="">Not linked</option>{properties.map((item) => <option value={item.id} key={item.id}>{item.name} · {item.city}</option>)}</select></label><label>Estimated budget<input name="budget" type="number" min="0" step="0.01" placeholder="0"/></label></> : <><label>Property name<input name="name" required minLength={2} defaultValue={property?.name} placeholder="Property title"/></label><label>Property type<select name="property_type" defaultValue={property?.property_type ?? "Apartment"}><option>Apartment</option><option>Villa</option><option>Plot</option><option>Independent house</option><option>Commercial</option></select></label><label>Transaction type<select name="transaction_type" defaultValue={property?.transaction_type ?? "sale"}><option value="sale">Sale</option><option value="rent">Rent</option></select></label><label>Neighborhood<input name="location" required defaultValue={property?.location} placeholder="Porur"/></label><label>City<input name="city" required defaultValue={property?.city} placeholder="Chennai"/></label><label>Full address<input name="full_address" required defaultValue={property?.full_address} placeholder="Street address, city"/></label><label>Price<input name="price" type="number" min="0" step="0.01" required defaultValue={property?.price} placeholder="0"/></label><label>BHK<input name="bhk" type="number" min="0" max="20" defaultValue={property?.bhk ?? ""} placeholder="0"/></label><label>Bedrooms<input name="bedrooms" type="number" min="0" max="20" defaultValue={property?.bedrooms ?? ""} placeholder="0"/></label><label>Bathrooms<input name="bathrooms" type="number" min="0" max="20" defaultValue={property?.bathrooms ?? ""} placeholder="0"/></label><label>Area (sq ft)<input name="square_feet" type="number" min="0" defaultValue={property?.square_feet ?? ""} placeholder="0"/></label><label>Furnishing<select name="furnishing" defaultValue={property?.furnishing ?? "Unfurnished"}><option>Unfurnished</option><option>Semi-furnished</option><option>Furnished</option></select></label><label>Availability<select name="availability" defaultValue={property?.availability ?? "Available"}><option>Available</option><option>Reserved</option><option>Pending</option><option>Sold</option><option>Rented</option></select></label><label className="full">Amenities (comma separated)<input name="amenities" defaultValue={property?.amenities.join(", ")} placeholder="Parking, Lift, Garden"/></label><label className="full">Description<textarea name="description" defaultValue={property?.description} placeholder="Property description..."/></label></>}</div>{type === "lead" && <label>Notes<textarea name="notes" placeholder="Add useful context for your team..."/></label>}{error && <p className="auth-error" role="alert">{error}</p>}<footer><Button secondary onClick={close} disabled={saving}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Saving..." : type === "lead" ? "Create lead" : editing ? "Save property" : "Add property"}</Button></footer></form></div></div>
}

function TelegramEmployeeLinkDialog({ close }: { close: () => void }) {
  const [status, setStatus] = useState<TelegramEmployeeLinkStatus | null>(null);
  const [linkCode, setLinkCode] = useState<TelegramEmployeeLinkCode | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    getTelegramEmployeeLinkStatus()
      .then((result) => { if (active) setStatus(result); })
      .catch((loadError: unknown) => {
        if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load Telegram account status.");
      });
    return () => { active = false; };
  }, []);

  const generateCode = async () => {
    if (busy) return;
    setBusy("generate");
    setError("");
    setNotice("");
    setLinkCode(null);
    try {
      setLinkCode(await createTelegramEmployeeLinkCode());
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to create a Telegram link code.");
    } finally {
      setBusy("");
    }
  };

  const unlink = async () => {
    if (busy || !window.confirm("Unlink your CRM employee account from Telegram?")) return;
    setBusy("unlink");
    setError("");
    setNotice("");
    try {
      setStatus(await unlinkTelegramEmployeeAccount());
      setLinkCode(null);
      setNotice("Your CRM employee account is unlinked from Telegram.");
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to unlink the Telegram account.");
    } finally {
      setBusy("");
    }
  };

  const copyCode = async () => {
    if (!linkCode) return;
    try {
      await navigator.clipboard.writeText(linkCode.verification_code);
      setNotice("One-time code copied.");
    } catch (copyError) {
      console.error("Could not copy the Telegram employee link code.", copyError);
      setError("The code could not be copied. Select and copy it manually.");
    }
  };

  return <div className="modal-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget) close();
  }}>
    <section className="modal telegram-employee-link-modal" role="dialog" aria-modal="true" aria-labelledby="telegram-employee-link-title">
      <header>
        <div><span className="eyebrow">EMPLOYEE SECURITY</span><h2 id="telegram-employee-link-title">Telegram account</h2></div>
        <button type="button" onClick={close} aria-label="Close"><Icon name="close"/></button>
      </header>
      <p>Link Telegram to this signed-in CRM account. Telegram usernames and display names are never used to verify employees.</p>
      <div className="telegram-employee-link-state" role="status">
        {status?.linked
          ? `Linked${status.linked_at ? ` since ${new Date(status.linked_at).toLocaleString()}` : ""}.`
          : "No employee Telegram account is linked."}
      </div>
      {linkCode && <div className="telegram-employee-link-code">
        <span>One-time verification code · expires in {linkCode.expires_in_minutes} minutes</span>
        <code>{linkCode.verification_code}</code>
        <p>In a private chat with the ShinecoreX bot, send <b>/link {linkCode.verification_code}</b>. Keep this code private.</p>
        <Button secondary onClick={() => void copyCode()}>Copy code</Button>
      </div>}
      {error && <p className="telegram-integration-message error" role="alert">{error}</p>}
      {notice && <p className="telegram-integration-message success" role="status">{notice}</p>}
      <p className="telegram-employee-link-note">Account linking requires safely rotated bot credentials and a restarted webhook.</p>
      <footer>
        {status?.linked
          ? <Button secondary disabled={busy !== ""} onClick={() => void unlink()}>{busy === "unlink" ? "Unlinking..." : "Unlink account"}</Button>
          : <Button disabled={busy !== ""} onClick={() => void generateCode()}>{busy === "generate" ? "Generating..." : "Generate one-time code"}</Button>}
        <Button secondary onClick={close}>Close</Button>
      </footer>
    </section>
  </div>;
}

function useModalExitAnimations() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const staged = new Map<HTMLElement, HTMLElement>();
    const stage = (backdrop: HTMLElement) => {
      if (staged.has(backdrop)) return;
      const clone = backdrop.cloneNode(true) as HTMLElement;
      clone.classList.add("modal-exit-pending");
      clone.setAttribute("aria-hidden", "true");
      clone.inert = true;
      const sourceControls = backdrop.querySelectorAll("input, textarea, select");
      const clonedControls = clone.querySelectorAll("input, textarea, select");
      sourceControls.forEach((source, index) => {
        const target = clonedControls[index];
        if (source instanceof HTMLInputElement && target instanceof HTMLInputElement) {
          target.value = source.value;
          target.checked = source.checked;
        } else if (source instanceof HTMLTextAreaElement && target instanceof HTMLTextAreaElement) {
          target.value = source.value;
        } else if (source instanceof HTMLSelectElement && target instanceof HTMLSelectElement) {
          target.value = source.value;
        }
      });
      document.body.append(clone);
      staged.set(backdrop, clone);
      window.setTimeout(() => {
        if (staged.get(backdrop) === clone) {
          clone.remove();
          staged.delete(backdrop);
        }
      }, 30_000);
    };

    const handleMouseDown = (event: MouseEvent) => {
      if (event.target instanceof HTMLElement && event.target.classList.contains("modal-backdrop")) {
        stage(event.target);
      }
    };
    const handleClick = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest("button");
      if (!button || button.disabled || !button.closest(".modal-backdrop")) return;
      const label = `${button.getAttribute("aria-label") ?? ""} ${button.textContent ?? ""}`.trim();
      if (/\b(close|cancel|keep it|delete|archive|confirm)\b/i.test(label)) {
        stage(button.closest(".modal-backdrop") as HTMLElement);
      }
    };
    const handleSubmit = (event: SubmitEvent) => {
      if (!(event.target instanceof HTMLFormElement)) return;
      const backdrop = event.target.closest<HTMLElement>(".modal-backdrop");
      if (backdrop) stage(backdrop);
    };
    const observer = new MutationObserver(() => {
      for (const [backdrop, clone] of staged) {
        if (backdrop.isConnected || !clone.isConnected || clone.classList.contains("modal-exiting")) continue;
        clone.classList.remove("modal-exit-pending");
        clone.classList.add("modal-exiting");
        window.setTimeout(() => {
          clone.remove();
          staged.delete(backdrop);
        }, 190);
      }
    });

    document.addEventListener("mousedown", handleMouseDown, true);
    document.addEventListener("click", handleClick, true);
    document.addEventListener("submit", handleSubmit, true);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("mousedown", handleMouseDown, true);
      document.removeEventListener("click", handleClick, true);
      document.removeEventListener("submit", handleSubmit, true);
      observer.disconnect();
      for (const clone of staged.values()) clone.remove();
    };
  }, []);
}

function App() {
  useModalExitAnimations();
  const [user,setUser]=useState<CrmUser|null>(null);
  const [authReady,setAuthReady]=useState(false);
  const [unreadNotifications,setUnreadNotifications]=useState(0);
  const [desktopNotificationStatus,setDesktopNotificationStatus]=useState<DesktopNotificationStatus>(() => {
    if (typeof window === "undefined" || !("Notification" in window) || !("serviceWorker" in navigator)) return "unsupported";
    return Notification.permission === "granted" ? "setup" : Notification.permission;
  });
  const [desktopNotificationError,setDesktopNotificationError]=useState("");
  const [telegramEmployeeLinkOpen,setTelegramEmployeeLinkOpen]=useState(false);
  const [page,setPage]=useState<Page>("Dashboard");
  const [collapsed,setCollapsed]=useState(false);
  const [mobileOpen,setMobileOpen]=useState(false);
  const [dark,setDark]=useState(readAuthTheme);
  const [reloadKey,setReloadKey]=useState(0);
  const [searchLeadTarget,setSearchLeadTarget]=useState<CrmLead|null>(null);
  const [searchPropertyTarget,setSearchPropertyTarget]=useState<CrmProperty|null>(null);
  const [propertyOptions,setPropertyOptions]=useState<CrmProperty[]>([]);
  const [reservationDraft,setReservationDraft]=useState<ReservationDraft|null>(null);
  const [modal,setModal]=useState<"lead"|"property"|"editProperty"|null>(null);
  const [editingProperty,setEditingProperty]=useState<CrmProperty|null>(null);
  const [soundEnabled,setSoundEnabled]=useState(true);
  const [soundReady,setSoundReady]=useState(false);
  const [soundVolume,setSoundVolume]=useState(72);
  const [soundError,setSoundError]=useState("");
  const [activeToast,setActiveToast]=useState<CrmNotification|null>(null);
  const [notificationDetails,setNotificationDetails]=useState<CrmNotification|null>(null);
  const [notificationActionError,setNotificationActionError]=useState("");
  const [assignmentTarget,setAssignmentTarget]=useState<CrmNotification|null>(null);
  const [conversationTarget,setConversationTarget]=useState<string|null>(null);
  const [conversationTargetChannel,setConversationTargetChannel]=useState<ConversationChannel|null>(null);
  const [siteVisitTarget,setSiteVisitTarget]=useState<string|null>(null);
  const [calendarFocusDate,setCalendarFocusDate]=useState<string|null>(null);
  const [activeCalendarReminder,setActiveCalendarReminder]=useState<CalendarItem|null>(null);
  const fallbackAudioContextRef=useRef<AudioContext|null>(null);
  const notificationSoundManagerRef=useRef<NotificationSoundManager|null>(null);
  const desktopNotificationRegistrationRef=useRef<ServiceWorkerRegistration|null>(null);
  const soundReadyRef=useRef(false);
  const soundInitializationRef=useRef<Promise<void>|null>(null);
  const notificationSeenIdsRef=useRef(new Set<string>());
  const pendingNotificationIdsRef=useRef(new Set<string>());
  const pendingNotificationCountRef=useRef(0);
  const notificationPollInitializedRef=useRef(false);
  const socketCreatedNotificationIdsRef=useRef(new Map<string,boolean>());
  const dismissedNotificationIdsRef=useRef(new Set<string>());
  const calendarReminderSeenIdsRef=useRef(new Set<string>());
  const activeCalendarReminderRef=useRef<CalendarItem|null>(null);
  const soundVolumeRef=useRef(72);
  const soundTestSequenceRef=useRef(0);
  const [pendingNotificationCount, setPendingNotificationCount] = useState(0);
  useEffect(() => {
    try {
      localStorage.setItem("shinecorex.auth.theme", dark ? "dark" : "light");
    } catch (themeError) {
      console.error("Could not save the CRM theme preference.", themeError);
    }
  }, [dark]);

  const setPendingNotificationState = (ids: string[], count: number) => {
    pendingNotificationIdsRef.current = new Set(ids);
    pendingNotificationCountRef.current = Math.max(0, count);
    setPendingNotificationCount(pendingNotificationCountRef.current);
  };
  const removePendingNotification = (id: string) => {
    if (!pendingNotificationIdsRef.current.delete(id)) return;
    pendingNotificationCountRef.current = Math.max(0, pendingNotificationCountRef.current - 1);
    setPendingNotificationCount(pendingNotificationCountRef.current);
  };
  const stopNotificationSound = (notificationId?: string) => {
    notificationSoundManagerRef.current?.stop(notificationId);
  };
  const queueDesktopNotification = (
    notification: ReturnType<typeof createCrmDesktopNotification>,
    eligibleAtArrival?: boolean,
  ) => {
    const shouldShow = () => {
      const permissionGranted = "Notification" in window && Notification.permission === "granted";
      if (eligibleAtArrival !== undefined) return permissionGranted && eligibleAtArrival;
      return shouldShowDesktopNotification(
        true,
        permissionGranted,
        document.visibilityState === "hidden",
        document.hasFocus(),
      );
    };
    if (!shouldShow() || !("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.ready.then((registration) => {
      if (!shouldShow()) return;
      const worker = desktopNotificationRegistrationRef.current?.active || registration.active;
      if (!worker) {
        console.error("Could not show desktop notification because the service worker is inactive.");
        return;
      }
      worker.postMessage({ type: "SHOW_CRM_NOTIFICATION", notification });
    }).catch((error: unknown) => {
      console.error("Could not reach the CRM desktop notification service worker.", error);
    });
  };
  const enableDesktopNotifications = async () => {
    setDesktopNotificationError("");
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
      setDesktopNotificationStatus("unsupported");
      return;
    }
    try {
      let permission = Notification.permission;
      if (permission === "default") permission = await Notification.requestPermission();
      if (permission === "denied") {
        setDesktopNotificationStatus("denied");
        return;
      }
      if (permission !== "granted") {
        setDesktopNotificationStatus("default");
        return;
      }
      setDesktopNotificationStatus("setup");
      const registration = await navigator.serviceWorker.register("/notification-sw.js");
      await navigator.serviceWorker.ready;
      desktopNotificationRegistrationRef.current = registration;
      setDesktopNotificationStatus("enabled");
    } catch (error) {
      console.error("Could not enable CRM desktop notifications.", error);
      setDesktopNotificationError(error instanceof Error ? error.message : "Desktop notifications could not be enabled.");
      setDesktopNotificationStatus("setup");
    }
  };
  const initializeFallbackAudioContext = () => {
    const AudioContextConstructor = window.AudioContext;
    if (!AudioContextConstructor) return Promise.resolve(false);
    try {
      const context = fallbackAudioContextRef.current ?? new AudioContextConstructor();
      fallbackAudioContextRef.current = context;
      const resumed = context.state === "running" ? Promise.resolve() : context.resume();
      return resumed.then(() => context.state === "running", (error: unknown) => {
        console.warn("Could not resume the CRM notification audio context.", error);
        return false;
      });
    } catch (error) {
      console.warn("Could not initialize the CRM notification audio context.", error);
      return Promise.resolve(false);
    }
  };
  const playWebAudioFallback = (volume: number, repeat: boolean, onEnded: () => void) => {
    const context = fallbackAudioContextRef.current;
    if (!context || context.state !== "running") {
      throw new Error("The browser audio fallback has not been enabled by a user interaction.");
    }

    let stopped = false;
    let repeatTimer: number | undefined;
    const activeNodes = new Set<{ oscillator: OscillatorNode; gain: GainNode }>();
    const playTone = () => {
      if (stopped) return;
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const node = { oscillator, gain };
      const startAt = context.currentTime;
      const peak = Math.max(0.0001, Math.min(1, volume) * 0.07);
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(peak, startAt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.24);
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(880, startAt);
      oscillator.frequency.setValueAtTime(660, startAt + 0.12);
      oscillator.connect(gain);
      gain.connect(context.destination);
      activeNodes.add(node);
      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
        activeNodes.delete(node);
        if (!repeat && !stopped) onEnded();
      };
      oscillator.start(startAt);
      oscillator.stop(startAt + 0.25);
    };

    playTone();
    if (repeat) repeatTimer = window.setInterval(playTone, 1_200);
    return () => {
      stopped = true;
      if (repeatTimer !== undefined) window.clearInterval(repeatTimer);
      activeNodes.forEach(({ oscillator, gain }) => {
        oscillator.disconnect();
        gain.disconnect();
      });
      activeNodes.clear();
    };
  };

  useEffect(() => {
    const soundManager = new NotificationSoundManager(null, {
      fallbackPlayer: playWebAudioFallback,
      onError: (error) => {
        console.error("Could not play CRM notification sound.", error);
        soundReadyRef.current = false;
        setSoundReady(false);
        setSoundError("Audio playback was blocked. Interact with the page to enable notification sound.");
      },
    });
    soundManager.setFallbackEnabled(true);
    notificationSoundManagerRef.current = soundManager;
    return () => {
      soundManager.destroy();
      notificationSoundManagerRef.current = null;
      const context = fallbackAudioContextRef.current;
      fallbackAudioContextRef.current = null;
      if (context && context.state !== "closed") {
        void context.close().catch((error: unknown) => {
          console.error("Could not close the CRM notification audio context.", error);
        });
      }
    };
  }, []);
  useEffect(() => {
    const handleUnauthorized = () => setUser(null);
    window.addEventListener("shinecorex:unauthorized", handleUnauthorized);
    return () => window.removeEventListener("shinecorex:unauthorized", handleUnauthorized);
  }, []);
  useEffect(() => {
    if (!getAccessToken()) {
      setAuthReady(true);
      return;
    }
    getCurrentUser().then(setUser).catch(() => setAccessToken(null)).finally(() => setAuthReady(true));
  }, []);
  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    const conversationId = params.get("conversation_id");
    const notificationId = params.get("desktop_notification_id");
    const calendarDate = params.get("desktop_calendar_date");
    const channelValue = params.get("desktop_channel");
    const channel = channelValue === "telegram" || channelValue === "live_chat" ? channelValue : null;
    if (!conversationId && !notificationId && !calendarDate) return;
    ["conversation_id", "desktop_notification_id", "desktop_calendar_date", "desktop_channel"].forEach((key) => params.delete(key));
    const remainingSearch = params.toString();
    window.history.replaceState({}, "", `${window.location.pathname}${remainingSearch ? `?${remainingSearch}` : ""}${window.location.hash}`);
    if (calendarDate) {
      setCalendarFocusDate(calendarDate);
      setPage("Calendar");
      return;
    }
    if (conversationId) {
      void openNotificationConversation(conversationId, channel, notificationId || undefined).catch((error: unknown) => {
        console.error("Could not open the CRM conversation from a desktop notification.", error);
      });
      return;
    }
    if (notificationId) {
      void listNotifications().then((result) => {
        const notification = result.notifications.find((item) => item.id === notificationId);
        setPage("Notifications");
        if (notification) void viewNotificationDetails(notification);
      }).catch((error: unknown) => {
        console.error("Could not open the CRM notification from a desktop notification.", error);
        setPage("Notifications");
      });
    }
  }, [user]);
  useEffect(() => {
    if (!user || !("Notification" in window) || !("serviceWorker" in navigator)) return undefined;
    let active = true;
    let registering = false;
    const syncPermission = () => {
      if (Notification.permission === "denied") {
        setDesktopNotificationStatus("denied");
        setDesktopNotificationError("");
        return;
      }
      if (Notification.permission !== "granted") {
        setDesktopNotificationStatus("default");
        setDesktopNotificationError("");
        return;
      }
      if (desktopNotificationRegistrationRef.current) {
        setDesktopNotificationStatus("enabled");
        return;
      }
      if (registering) return;
      registering = true;
      setDesktopNotificationStatus("setup");
      navigator.serviceWorker.register("/notification-sw.js").then(async (registration) => {
        await navigator.serviceWorker.ready;
        if (!active) return;
        desktopNotificationRegistrationRef.current = registration;
        setDesktopNotificationStatus("enabled");
        setDesktopNotificationError("");
      }).catch((error: unknown) => {
        if (!active) return;
        console.error("Could not initialize CRM desktop notifications.", error);
        setDesktopNotificationError(error instanceof Error ? error.message : "Desktop notification setup failed.");
        setDesktopNotificationStatus("setup");
      }).finally(() => { registering = false; });
    };
    syncPermission();
    window.addEventListener("focus", syncPermission);
    return () => {
      active = false;
      window.removeEventListener("focus", syncPermission);
    };
  }, [user]);
  useEffect(() => {
    if (!user) return;
    listProperties().then((result) => setPropertyOptions(result.properties)).catch(() => setPropertyOptions([]));
  }, [user, reloadKey]);
  useEffect(() => {
    if (!user) {
      setUnreadNotifications(0);
      pendingNotificationIdsRef.current.clear();
      pendingNotificationCountRef.current = 0;
      setPendingNotificationCount(0);
      stopNotificationSound();
      return undefined;
    }
    let active = true;
    let loading = false;
    const userKey = user.id;
    const storageKey = (name: string) => `shinecorex.notifications.${userKey}.${name}`;
    const loadIdSet = (name: string) => {
      try {
        const values = JSON.parse(localStorage.getItem(storageKey(name)) || "[]");
        return new Set<string>(Array.isArray(values) ? values.filter((value): value is string => typeof value === "string") : []);
      } catch (error) {
        console.error(`Could not read saved ${name} notification state.`, error);
        return new Set<string>();
      }
    };
    const savedSound = localStorage.getItem(storageKey("sound-enabled"));
    const savedVolumeText = localStorage.getItem(storageKey("sound-volume"));
    const savedVolume = savedVolumeText === null ? 72 : Number(savedVolumeText);
    const soundOn = savedSound !== "false";
    const volume = Number.isFinite(savedVolume) && savedVolume >= 0 && savedVolume <= 100 ? savedVolume : 72;
    soundVolumeRef.current = volume;
    setSoundEnabled(soundOn);
    setSoundVolume(volume);
    notificationSoundManagerRef.current?.setEnabled(soundOn);
    setSoundError("");
    dismissedNotificationIdsRef.current = loadIdSet("dismissed");
    notificationSeenIdsRef.current.clear();
    notificationPollInitializedRef.current = false;
    socketCreatedNotificationIdsRef.current.clear();
    setActiveToast(null);

    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        const result = await listNotifications(false, true);
        if (!active) return;
        setUnreadNotifications(result.unread_count);
        setPendingNotificationState(
          result.notifications.map((item) => item.id),
          result.pending_count,
        );
        const toastItems = result.notifications.filter((item) => (
          item.kind === "customer_assistance" || item.kind === "site_visit" || item.kind === "customer_message" || item.kind === "callback_request"
        ));
        const toastById = new Map(toastItems.map((item) => [item.id, item]));
        if (!notificationPollInitializedRef.current) {
          result.notifications.forEach((item) => notificationSeenIdsRef.current.add(item.id));
          notificationPollInitializedRef.current = true;
          result.notifications.forEach((item) => {
            if (!socketCreatedNotificationIdsRef.current.has(item.id)) return;
            const eligibleAtArrival = socketCreatedNotificationIdsRef.current.get(item.id) === true;
            socketCreatedNotificationIdsRef.current.delete(item.id);
            if (eligibleAtArrival) queueDesktopNotification(createCrmDesktopNotification(item), true);
          });
          const outstandingHandoff = toastItems.find((item) => (
            item.kind === "customer_assistance" &&
            !item.acknowledged_at &&
            !item.viewed_at &&
            !dismissedNotificationIdsRef.current.has(item.id) &&
            item.response_deadline_at &&
            (item.response_status === "Pending" || item.response_status === "Assigned" || item.response_status === "Overdue")
          ));
          const outstanding = outstandingHandoff || toastItems.find((item) => (
            !item.acknowledged_at
            && !item.viewed_at
            && !dismissedNotificationIdsRef.current.has(item.id)
          ));
          if (outstanding) setActiveToast(outstanding);
        } else {
          const { newItems, newAlerts } = collectNewNotifications(
            result.notifications,
            notificationSeenIdsRef.current,
          );
          newItems.forEach((item) => {
            const wasCreatedBySocket = socketCreatedNotificationIdsRef.current.has(item.id);
            const eligibleAtArrival = socketCreatedNotificationIdsRef.current.get(item.id);
            socketCreatedNotificationIdsRef.current.delete(item.id);
            if (wasCreatedBySocket) {
              if (eligibleAtArrival) queueDesktopNotification(createCrmDesktopNotification(item), true);
            } else {
              queueDesktopNotification(createCrmDesktopNotification(item));
            }
          });
          newItems
            .filter((item) => !item.acknowledged_at && !item.viewed_at)
            .forEach((item) => notificationSoundManagerRef.current?.playOnce(
              item.id,
              soundVolumeRef.current / 100,
              item.kind === "customer_assistance",
            ));
          const nextToast = newAlerts.find((item) => !dismissedNotificationIdsRef.current.has(item.id));
          if (nextToast) setActiveToast(nextToast);
        }
        setActiveToast((current) => {
          if (!current) return current;
          const latest = toastById.get(current.id);
          if (!latest || latest.viewed_at || dismissedNotificationIdsRef.current.has(current.id)) return null;
          return latest;
        });
      } catch (error) {
        if (active) console.error("Could not refresh CRM notifications.", error);
      } finally {
        loading = false;
      }
    };
    void refresh();
    const socket = io(getApiOrigin(), {
      auth: { token: getAccessToken() },
    });
    const refreshFromSocket = () => {
      void refresh();
      window.dispatchEvent(new Event("shinecorex:notifications-changed"));
    };
    const refreshFromCreation = (payload: {
      notificationId?: string;
      notificationIds?: string[];
      kind?: string;
    } = {}) => {
      const createdIds = [
        ...(payload.notificationIds || []),
        ...(payload.notificationId ? [payload.notificationId] : []),
      ].filter((id): id is string => Boolean(id));
      const eligibleAtArrival = shouldShowDesktopNotification(
        true,
        "Notification" in window && Notification.permission === "granted",
        document.visibilityState === "hidden",
        document.hasFocus(),
      );
      createdIds.forEach((id) => socketCreatedNotificationIdsRef.current.set(id, eligibleAtArrival));
      if (eligibleAtArrival && createdIds.length) {
        void listNotifications().then((result) => {
          if (!active) return;
          result.notifications.forEach((item) => {
            if (socketCreatedNotificationIdsRef.current.get(item.id) !== true) return;
            socketCreatedNotificationIdsRef.current.delete(item.id);
            queueDesktopNotification(createCrmDesktopNotification(item), true);
          });
        }).catch((error: unknown) => {
          if (active) console.error("Could not load a newly created CRM notification for desktop display.", error);
        });
      }
      if (payload.kind === "callback_request") {
        const callbackIds = [
          ...(payload.notificationIds || []),
          ...(payload.notificationId ? [payload.notificationId] : []),
        ];
        callbackIds.forEach((id) => {
          if (!id) return;
          notificationSoundManagerRef.current?.playOnce(
            id,
            soundVolumeRef.current / 100,
          );
        });
      }
      refreshFromSocket();
    };
    const refreshFromAcknowledgement = (payload: {
      notificationId?: string;
      notificationIds?: string[];
    } = {}) => {
      const acknowledgedIds = [
        ...(payload.notificationIds || []),
        ...(payload.notificationId ? [payload.notificationId] : []),
      ];
      acknowledgedIds.forEach((id) => {
        stopNotificationSound(id);
        removePendingNotification(id);
      });
      refreshFromSocket();
    };
    const refreshFromInteraction = (payload: {
      notificationId?: string;
      notificationIds?: string[];
    } = {}) => {
      [
        ...(payload.notificationIds || []),
        ...(payload.notificationId ? [payload.notificationId] : []),
      ].forEach((id) => stopNotificationSound(id));
      refreshFromSocket();
    };
    socket.on("notification:created", refreshFromCreation);
    socket.on("notification:acknowledged", refreshFromAcknowledgement);
    socket.on("notification:updated", refreshFromInteraction);
    socket.on("notification:viewed", refreshFromInteraction);
    socket.on("connect", refreshFromSocket);
    socket.on("connect_error", (error) => {
      console.error("CRM notification realtime connection failed.", error.message);
    });
    const timer = window.setInterval(() => { void refresh(); }, 3000);
    return () => {
      active = false;
      window.clearInterval(timer);
      socket.disconnect();
    };
  }, [user]);
  useEffect(() => {
    if (!user) {
      calendarReminderSeenIdsRef.current.clear();
      activeCalendarReminderRef.current = null;
      setActiveCalendarReminder(null);
      return undefined;
    }

    const storageKey = `shinecorex.notifications.${user.id}.calendar-reminders`;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "[]");
      calendarReminderSeenIdsRef.current = new Set(
        Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [],
      );
    } catch (error) {
      console.error("Could not read saved calendar reminder state.", error);
      calendarReminderSeenIdsRef.current.clear();
    }
    activeCalendarReminderRef.current = null;
    setActiveCalendarReminder(null);

    let active = true;
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      const now = Date.now();
      try {
        const result = await listCalendarEvents(
          new Date(now).toISOString(),
          new Date(now + VISIT_REMINDER_WINDOW_MS).toISOString(),
        );
        if (!active || activeCalendarReminderRef.current) return;
        const reminder = result.events.find((event) => (
          !calendarReminderSeenIdsRef.current.has(event.id)
          && isVisitReminderDue(event, now)
        ));
        if (!reminder) return;

        activeCalendarReminderRef.current = reminder;
        setActiveCalendarReminder(reminder);
      } catch (error) {
        if (active) console.error("Could not check upcoming site visit reminders.", error);
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 30_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [user]);
  useEffect(() => {
    if (!user || activeToast || !activeCalendarReminder) return;
    const reminderId = activeCalendarReminder.id;
    if (calendarReminderSeenIdsRef.current.has(reminderId)) return;
    calendarReminderSeenIdsRef.current.add(reminderId);
    try {
      localStorage.setItem(
        `shinecorex.notifications.${user.id}.calendar-reminders`,
        JSON.stringify(Array.from(calendarReminderSeenIdsRef.current).slice(-500)),
      );
    } catch (error) {
      console.error("Could not save calendar reminder state.", error);
    }
    notificationSoundManagerRef.current?.playOnce(
      `calendar-visit:${reminderId}`,
      soundVolumeRef.current / 100,
    );
  }, [user, activeToast, activeCalendarReminder]);
  useEffect(() => {
    if (!activeCalendarReminder) return;
    queueDesktopNotification(createVisitDesktopNotification(activeCalendarReminder));
  }, [activeCalendarReminder?.id]);
  const notificationPreferenceKey=(name:string)=>`shinecorex.notifications.${user?.id || "anonymous"}.${name}`;
  const initializeSound=async(test:boolean)=>{
    try {
      if (!soundReadyRef.current) {
        let initialization = soundInitializationRef.current;
        if (!initialization) {
          initialization = (async () => {
            const fallbackReady = await initializeFallbackAudioContext();
            if (!fallbackReady) {
              throw new Error("The browser audio fallback could not be initialized.");
            }
            soundReadyRef.current = true;
            notificationSoundManagerRef.current?.setReady(true);
            setSoundReady(true);
            setSoundError("");
          })();
          soundInitializationRef.current = initialization;
        }
        try {
          await initialization;
        } finally {
          if (soundInitializationRef.current === initialization) soundInitializationRef.current = null;
        }
      }
      if (test) {
        notificationSoundManagerRef.current?.playOnce(
          `test:${Date.now()}:${++soundTestSequenceRef.current}`,
          soundVolumeRef.current / 100,
        );
      }
    } catch(error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.error("Could not initialize CRM notification audio.",error);
      setSoundReady(false);
      setSoundError(error instanceof Error && error.message.includes("load")
        ? error.message
        : "Audio is blocked or unavailable. Interact with this page and try enabling sound again.");
    }
  };
  useEffect(() => {
    if (soundReady || !soundEnabled) return undefined;
    const enableAudioOnInteraction = (event: Event) => {
      if (event.target instanceof Element && event.target.closest(".notification-test-sound, .dashboard-enable-sound")) return;
      void initializeSound(false);
    };
    window.addEventListener("pointerdown", enableAudioOnInteraction);
    window.addEventListener("keydown", enableAudioOnInteraction);
    return () => {
      window.removeEventListener("pointerdown", enableAudioOnInteraction);
      window.removeEventListener("keydown", enableAudioOnInteraction);
    };
  }, [user, soundReady, soundEnabled]);
  const title=useMemo(()=>page==="Communication"?"Communication center":page,[page]);
  useEffect(() => {
    const baseTitle = page === "Communication" ? "Communication center" : page;
    const flash = Boolean(activeToast) && unreadNotifications > 0;
    if (!flash) {
      document.title = `${unreadNotifications ? `(${unreadNotifications}) ` : ""}ShinecoreX CRM · ${baseTitle}`;
      return () => { document.title = "ShinecoreX CRM"; };
    }
    let showAlert = true;
    const updateTitle = () => {
      document.title = showAlert
        ? `(${unreadNotifications}) New customer message`
        : `(${unreadNotifications}) ShinecoreX CRM · ${baseTitle}`;
      showAlert = !showAlert;
    };
    updateTitle();
    const timer = window.setInterval(updateTitle, 1000);
    return () => {
      window.clearInterval(timer);
      document.title = `ShinecoreX CRM · ${baseTitle}`;
    };
  }, [page, activeToast?.id, activeToast?.kind, unreadNotifications]);
  if(!authReady) return <main className="auth-shell"><p className="booking-empty">Checking CRM session...</p></main>;
  if(!user) return <Auth onEnter={setUser}/>;
  const employee=user.role==="employee";
  const logout=()=>{stopNotificationSound();setAccessToken(null);setUser(null);};
  const onCreated=()=>setReloadKey((value)=>value+1);
  const openPropertyEditor=(property:CrmProperty)=>{setEditingProperty(property);setModal("editProperty");};
  const closeModal=()=>{setModal(null);setEditingProperty(null);};
  const toggleSound=(enabled:boolean)=>{
    setSoundEnabled(enabled);
    notificationSoundManagerRef.current?.setEnabled(enabled);
    setSoundError("");
    try { localStorage.setItem(notificationPreferenceKey("sound-enabled"),String(enabled)); }
    catch(error) { console.error("Could not save notification sound preference.",error); }
    if(enabled) void initializeSound(false);
  };
  const changeSoundVolume=(volume:number)=>{
    const safeVolume=Math.max(0,Math.min(100,volume));
    soundVolumeRef.current=safeVolume;
    setSoundVolume(safeVolume);
    try { localStorage.setItem(notificationPreferenceKey("sound-volume"),String(safeVolume)); }
    catch(error) { console.error("Could not save notification volume preference.",error); }
  };
  const enableAndTestSound=()=>{
    setSoundEnabled(true);
    notificationSoundManagerRef.current?.setEnabled(true);
    setSoundError("");
    try { localStorage.setItem(notificationPreferenceKey("sound-enabled"),"true"); }
    catch(error) { console.error("Could not save notification sound preference.",error); }
    void initializeSound(true);
  };
  const acknowledgeNotification=async(id:string)=>{
    stopNotificationSound(id);
    try {
      const result=await acknowledgeCrmNotification(id);
      if(result.updated) {
        removePendingNotification(id);
        const acknowledgedAt=new Date().toISOString();
        setNotificationDetails((current)=>current?.id===id
          ? {...current,acknowledged_at:acknowledgedAt,read_at:current.read_at||acknowledgedAt,notification_state:"ACKNOWLEDGED"}
          : current);
        setActiveToast((current)=>current?.id===id
          ? {...current,acknowledged_at:acknowledgedAt,read_at:current.read_at||acknowledgedAt,notification_state:"ACKNOWLEDGED"}
          : current);
      }
      setNotificationActionError("");
    } catch(error) {
      setNotificationActionError(error instanceof Error ? error.message : "The notification could not be acknowledged.");
      throw error;
    }
  };
  const dismissToast=async(item:CrmNotification)=>{
    stopNotificationSound(item.id);
    dismissedNotificationIdsRef.current.add(item.id);
    try { localStorage.setItem(notificationPreferenceKey("dismissed"),JSON.stringify(Array.from(dismissedNotificationIdsRef.current).slice(-200))); }
    catch(error) { console.error("Could not save dismissed notification state.",error); }
    setActiveToast((current)=>current?.id===item.id?null:current);
  };
  const dismissCalendarReminder=()=>{
    const reminder=activeCalendarReminderRef.current;
    if(reminder) stopNotificationSound(`calendar-visit:${reminder.id}`);
    activeCalendarReminderRef.current=null;
    setActiveCalendarReminder(null);
  };
  const viewCalendarReminder=()=>{
    const reminder=activeCalendarReminderRef.current;
    if(!reminder) return;
    setCalendarFocusDate(calendarDateKey(reminder.starts_at));
    setPage("Calendar");
    dismissCalendarReminder();
  };
  const viewNotificationDetails=async(item:CrmNotification)=>{
    stopNotificationSound(item.id);
    setNotificationDetails({
      ...item,
      viewed_at:item.viewed_at||new Date().toISOString(),
      notification_state:item.acknowledged_at?"ACKNOWLEDGED":item.assigned_to?"ASSIGNED":"VIEWED",
    });
    setNotificationActionError("");
    setActiveToast(null);
    try {
      await markNotificationViewed(item.id);
    } catch(error) {
      setNotificationActionError(error instanceof Error ? error.message : "The notification view could not be recorded.");
    }
  };
  const navigateToConversation=(conversationId:string, channel:ConversationChannel|null)=>{
    setConversationTarget(conversationId);
    setConversationTargetChannel(channel);
    setPage("Communication");
    setActiveToast(null);
    setNotificationDetails(null);
    setAssignmentTarget(null);
  };
  const openNotificationConversation=async(
    conversationId:string,
    channel:ConversationChannel|null,
    notificationId?:string,
  )=>{
    if(notificationId) {
      stopNotificationSound(notificationId);
      await acknowledgeNotification(notificationId);
    }
    navigateToConversation(conversationId,channel);
  };
  const takeOverNotificationRequest=async(item:CrmNotification)=>{
    stopNotificationSound(item.id);
    const updated=await takeOverNotification(item.id);
    removePendingNotification(item.id);
    setActiveToast((current)=>current?.id===item.id?{...current,...updated}:current);
    onCreated();
    setNotificationDetails(null);
    if(item.conversation_id) navigateToConversation(item.conversation_id,item.channel);
  };
  const assignNotificationRequest=async(item:CrmNotification,assignedTo:string,reassign:boolean)=>{
    stopNotificationSound(item.id);
    const updated=await assignNotification(item.id,assignedTo,reassign);
    setActiveToast((current)=>current?.id===item.id?{...current,...updated}:current);
    onCreated();
  };
  const confirmCallbackTimeRequest=async(item:CrmNotification)=>{
    const updated=await confirmCallbackTime(item.id);
    const updateConfirmation=(current:CrmNotification|null)=>current?.id===item.id?{
        ...current,
        callback_confirmed_at:updated.callback_confirmed_at,
        requested_callback_date:updated.requested_callback_date,
        requested_callback_time:updated.requested_callback_time,
        requested_callback_timezone:updated.requested_callback_timezone,
        assigned_to:updated.assigned_to,
        assigned_to_name:updated.assigned_to_name,
        customer_confirmation_email_status:current.customer_confirmation_email_status || "pending",
      }:current;
    setNotificationDetails(updateConfirmation);
    setActiveToast(updateConfirmation);
    onCreated();
  };
  const retryCallbackEmailRequest=async(
    item:CrmNotification,
    recipientType:"employee"|"customer"|"customer_confirmation",
  )=>{
    await retryCallbackEmail(item.id,recipientType);
    const statusField=recipientType==="employee"
      ? "employee_email_status"
      : recipientType==="customer"
        ? "customer_email_status"
        : "customer_confirmation_email_status";
    const updateRetry=(current:CrmNotification|null)=>current?.id===item.id
      ?{...current,[statusField]:"pending"}
      :current;
    setNotificationDetails(updateRetry);
    setActiveToast(updateRetry);
    onCreated();
  };
  const openAssignment=async(item:CrmNotification)=>{
    stopNotificationSound(item.id);
    setNotificationDetails(null);
    setAssignmentTarget(item);
  };
  const openGlobalSearchResult=(result:GlobalSearchResult)=>{
    setMobileOpen(false);
    if(result.kind==="lead") {
      setSearchLeadTarget(result.record);
      setPage("Leads");
    } else if(result.kind==="property") {
      setSearchPropertyTarget(result.record);
      setPage("Properties");
    } else {
      setSiteVisitTarget(result.record.id);
      setPage("Bookings");
    }
  };
  const content:Record<Page,ReactNode>={
    Dashboard:<Dashboard setPage={setPage} employee={employee} employeeName={user.display_name} reloadKey={reloadKey} onLinkTelegram={()=>setTelegramEmployeeLinkOpen(true)} soundReady={soundReady} soundError={soundError} onEnableSound={()=>toggleSound(true)} desktopNotificationStatus={desktopNotificationStatus} desktopNotificationError={desktopNotificationError} onEnableDesktopNotifications={()=>void enableDesktopNotifications()}/>, Leads:<Leads openModal={()=>setModal("lead")} reloadKey={reloadKey} properties={propertyOptions} setPage={setPage} onChanged={onCreated} initialLead={searchLeadTarget} onInitialLeadOpened={()=>setSearchLeadTarget(null)}/>,
    Properties:<Properties openModal={()=>setModal("property")} onEditProperty={openPropertyEditor} reloadKey={reloadKey} canManage={user.role==="admin"} initialProperty={searchPropertyTarget} onInitialPropertyOpened={()=>setSearchPropertyTarget(null)}/>, Deals:<Deals properties={propertyOptions} reloadKey={reloadKey} onChanged={onCreated} canManage={user.role==="admin"}/>, Bookings:<Bookings reloadKey={reloadKey} onChanged={onCreated} user={user} onStartReservation={(booking)=>{setReservationDraft({leadId:booking.leadId,customerName:booking.customer,customerPhone:booking.contact,propertyId:booking.propertyId,propertyName:booking.property,assignedTo:booking.assignedTo,assignedToName:booking.employee});setPage("Bookings");}} initialVisitId={siteVisitTarget} onInitialVisitOpened={()=>setSiteVisitTarget(null)} initialDraft={reservationDraft} clearDraft={()=>setReservationDraft(null)}/>, Calendar:<CalendarPage setPage={setPage} properties={propertyOptions} reloadKey={reloadKey} onChanged={onCreated} focusDate={calendarFocusDate} onFocusDateApplied={()=>setCalendarFocusDate(null)}/>, Tasks:<Tasks properties={propertyOptions} reloadKey={reloadKey} onChanged={onCreated} user={user}/>,
    Communication:<Communication key={`${conversationTargetChannel || "live_chat"}:${conversationTarget || "communication"}`} user={user} initialConversationId={conversationTarget} initialConversationChannel={conversationTargetChannel} setPage={setPage}/>, Employees:<Employees user={user} reloadKey={reloadKey} onChanged={onCreated}/>, Activity:<Activity/>, Reports:<Reports/>, Notifications:<Notifications
      currentUserId={user.id}
      isAdmin={user.role==="admin"}
      desktopNotificationStatus={desktopNotificationStatus}
      desktopNotificationError={desktopNotificationError}
      onEnableDesktopNotifications={()=>void enableDesktopNotifications()}
      pendingNotificationCount={pendingNotificationCount}
      onAcknowledge={acknowledgeNotification}
      onViewDetails={viewNotificationDetails}
      onOpenConversation={openNotificationConversation}
      onTakeOver={takeOverNotificationRequest}
      onAssign={openAssignment}
      onConfirmCallbackTime={confirmCallbackTimeRequest}
      soundEnabled={soundEnabled}
      soundReady={soundReady}
      soundVolume={soundVolume}
      soundError={soundError}
      onToggleSound={toggleSound}
      onVolumeChange={changeSoundVolume}
      onTestSound={enableAndTestSound}
    />,
    Settings:<Settings dark={dark} setDark={setDark} employee={employee} user={user}
      soundEnabled={soundEnabled}
      soundReady={soundReady}
      soundVolume={soundVolume}
      soundError={soundError}
      onToggleSound={toggleSound}
      onVolumeChange={changeSoundVolume}
      onTestSound={enableAndTestSound}
    />,
  };
  return <div className={`app-shell ${dark?"dark":""} ${collapsed?"is-collapsed":""}`}>
    <aside className={`sidebar ${mobileOpen?"mobile-open":""}`}><div className="sidebar-brand"><Brand compact={collapsed}/><button onClick={()=>setCollapsed(!collapsed)}><Icon name="menu"/></button></div><div className="role-pill"><span>{user.role.toUpperCase()} WORKSPACE</span></div><nav>{nav.filter(x=>!employee||!["Employees","Settings"].includes(x.page)).map(item=><button key={item.page} className={page===item.page?"active":""} onClick={()=>{setPage(item.page);setMobileOpen(false)}} title={item.page}><Icon name={item.icon}/>{!collapsed&&<span>{item.page}</span>}</button>)}</nav><div className="sidebar-bottom"><div className="user-mini"><Avatar initials={user.display_name.split(" ").map((part)=>part[0]).join("").slice(0,2)}/>{!collapsed&&<div><b>{user.display_name}</b><span>{user.role}</span></div>}{!collapsed&&<button onClick={logout} title="Sign out"><Icon name="logout" size={16}/></button>}</div></div></aside>
    <main className="workspace"><header className="topbar"><button className="mobile-menu" onClick={()=>setMobileOpen(!mobileOpen)}><Icon name="menu"/></button><div className="breadcrumbs"><CompanyLogo variant={dark ? "dark" : "light"} className="header-company-logo"/><Icon name="arrow" size={12}/><b>{title}</b></div><div className="top-actions"><GlobalSearch onOpen={openGlobalSearchResult}/><button onClick={()=>setDark(!dark)} aria-label="Toggle theme"><Icon name={dark?"sun":"moon"}/></button><button className="bell-button" onClick={()=>setPage("Notifications")} aria-label={`Notifications${unreadNotifications ? `, ${unreadNotifications} unread` : ""}`}><Icon name="bell"/>{unreadNotifications > 0 && <i/>}</button><div className="top-profile"><Avatar initials={user.display_name.split(" ").map((part)=>part[0]).join("").slice(0,2)} size="sm"/><div><b>{user.display_name}</b><span>{user.role}</span></div></div></div></header><div className="workspace-scroll">{content[page]}</div></main>
    {mobileOpen&&<button className="mobile-scrim" onClick={()=>setMobileOpen(false)}/>}
    {modal&&<Modal type={modal} close={closeModal} onCreated={onCreated} properties={propertyOptions} property={editingProperty ?? undefined}/>}
    {telegramEmployeeLinkOpen&&<TelegramEmployeeLinkDialog close={()=>setTelegramEmployeeLinkOpen(false)}/>}
    <ToastPresence open={Boolean(activeToast || activeCalendarReminder)}>
      {activeToast ? <SiteVisitNotificationToast
        key={activeToast.id}
        item={activeToast}
        currentUserId={user.id}
        isAdmin={user.role==="admin"}
        onViewDetails={viewNotificationDetails}
        onOpenConversation={openNotificationConversation}
        onTakeOver={takeOverNotificationRequest}
        onAssign={openAssignment}
        onAcknowledge={acknowledgeNotification}
        onConfirmCallbackTime={confirmCallbackTimeRequest}
        onDismiss={dismissToast}
      /> : activeCalendarReminder ? <CalendarVisitReminderToast
        key={activeCalendarReminder.id}
        item={activeCalendarReminder}
        onView={viewCalendarReminder}
        onDismiss={dismissCalendarReminder}
      /> : null}
    </ToastPresence>
    {notificationDetails&&<NotificationDetailsDialog
      item={notificationDetails}
      error={notificationActionError}
      currentUserId={user.id}
      isAdmin={user.role==="admin"}
      onClose={()=>setNotificationDetails(null)}
      onAcknowledge={acknowledgeNotification}
      onOpenConversation={openNotificationConversation}
      onTakeOver={takeOverNotificationRequest}
      onAssign={openAssignment}
      onConfirmCallbackTime={confirmCallbackTimeRequest}
      onRetryCallbackEmail={retryCallbackEmailRequest}
    />}
    {assignmentTarget&&<NotificationAssignmentDialog
      notification={assignmentTarget}
      currentUserId={user.id}
      onClose={()=>setAssignmentTarget(null)}
      onAssigned={assignNotificationRequest}
    />}
  </div>;
}

export default App;
