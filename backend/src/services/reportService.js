import { pool } from "../db/pool.js";
import { listLeads } from "./leadService.js";

function periodBounds(days) {
  const safeDays = Math.min(3650, Math.max(1, Number(days) || 90));
  return {
    from: new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString(),
    to: new Date().toISOString(),
  };
}

export async function getReportSummary({ days = 90, employee_id = "", database = pool } = {}) {
  const { from, to } = periodBounds(days);
  const employee = employee_id || null;
  const [leads, customers, properties, propertyStatuses, propertyTypes, deals, visits, reservations, tasks, employeeRows, monthlyLeads, monthlyBookings, monthlyRevenue, leadStatuses, leadSources, dealStages, reservationStatuses] = await Promise.all([
    database.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'Converted')::int AS converted
       FROM leads WHERE created_at >= $1 AND created_at < $2`,
      [from, to],
    ),
    database.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE created_at >= $1 AND created_at < $2)::int AS new_customers
       FROM customers`,
      [from, to],
    ),
    database.query(
      `SELECT COUNT(*)::int AS total FROM properties
       WHERE archived_at IS NULL AND is_demo = FALSE
         AND created_at >= $1 AND created_at < $2`,
      [from, to],
    ),
    database.query(
      `SELECT availability AS status, COUNT(*)::int AS count
       FROM properties
       WHERE archived_at IS NULL AND is_demo = FALSE
       GROUP BY availability ORDER BY availability`,
    ),
    database.query(
      `SELECT property_type, COUNT(*)::int AS count
       FROM properties
       WHERE archived_at IS NULL AND is_demo = FALSE
       GROUP BY property_type ORDER BY property_type`,
    ),
    database.query(
      `SELECT COUNT(*) FILTER (WHERE created_at >= $1 AND created_at < $2)::int AS total,
              COUNT(*) FILTER (
                WHERE stage IN ('Closed Won','Won') AND updated_at >= $1 AND updated_at < $2
              )::int AS closed_won,
              COALESCE(SUM(amount) FILTER (
                WHERE stage IN ('Closed Won','Won') AND updated_at >= $1 AND updated_at < $2
              ), 0) AS revenue
       FROM deals
       WHERE archived_at IS NULL
         AND ($3::uuid IS NULL OR COALESCE(assigned_to, created_by) = $3)`,
      [from, to, employee],
    ),
    database.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'Pending Confirmation')::int AS pending,
              COUNT(*) FILTER (WHERE status = 'Assigned')::int AS assigned,
              COUNT(*) FILTER (WHERE status = 'Confirmed')::int AS confirmed,
              COUNT(*) FILTER (WHERE status = 'Completed')::int AS completed,
              COUNT(*) FILTER (WHERE status = 'Cancelled')::int AS cancelled
       FROM site_visits
       WHERE created_at >= $1 AND created_at < $2
         AND ($3::uuid IS NULL OR assigned_to = $3)`,
      [from, to, employee],
    ),
    database.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'Pending')::int AS pending,
              COUNT(*) FILTER (WHERE status = 'Confirmed')::int AS confirmed,
              COUNT(*) FILTER (WHERE status = 'Cancelled')::int AS cancelled
       FROM property_reservations
       WHERE created_at >= $1 AND created_at < $2
         AND ($3::uuid IS NULL OR assigned_to = $3)`,
      [from, to, employee],
    ),
    database.query(
      `SELECT COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE status = 'Completed')::int AS completed,
              COUNT(*) FILTER (WHERE status <> 'Completed')::int AS pending
       FROM tasks
       WHERE created_at >= $1 AND created_at < $2
         AND ($3::uuid IS NULL OR assigned_to = $3)`,
      [from, to, employee],
    ),
    database.query(
      `SELECT u.id, u.display_name,
              (SELECT COUNT(*)::int FROM site_visits v WHERE v.assigned_to = u.id AND v.created_at >= $1 AND v.created_at < $2) AS bookings,
              (SELECT COUNT(*)::int FROM property_reservations r WHERE r.assigned_to = u.id AND r.created_at >= $1 AND r.created_at < $2) AS reservations,
              (SELECT COUNT(*)::int FROM tasks t WHERE t.assigned_to = u.id AND t.status = 'Completed' AND t.updated_at >= $1 AND t.updated_at < $2) AS completed_tasks,
              (SELECT COALESCE(SUM(d.amount),0) FROM deals d WHERE d.archived_at IS NULL AND COALESCE(d.assigned_to, d.created_by) = u.id AND d.stage IN ('Closed Won','Won') AND d.updated_at >= $1 AND d.updated_at < $2) AS revenue
       FROM users u WHERE u.role = 'employee' AND u.is_active = TRUE
         AND ($3::uuid IS NULL OR u.id = $3)
       ORDER BY u.display_name`,
      [from, to, employee],
    ),
    database.query(
      `SELECT to_char(created_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM') AS month,
              COUNT(*)::int AS count
       FROM leads
       WHERE created_at >= $1 AND created_at < $2
       GROUP BY 1 ORDER BY 1`,
      [from, to],
    ),
    database.query(
      `SELECT to_char(starts_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM') AS month,
              COUNT(*)::int AS count
       FROM site_visits
       WHERE starts_at >= $1::timestamptz AND starts_at < $2::timestamptz
       GROUP BY 1 ORDER BY 1`,
      [from, to],
    ),
    database.query(
      `SELECT to_char(updated_at AT TIME ZONE 'Asia/Kolkata','YYYY-MM') AS month,
              COALESCE(SUM(amount) FILTER (WHERE stage IN ('Closed Won','Won')),0) AS revenue
       FROM deals
       WHERE archived_at IS NULL
         AND stage IN ('Closed Won','Won')
         AND updated_at >= $1 AND updated_at < $2
         AND ($3::uuid IS NULL OR COALESCE(assigned_to, created_by) = $3)
       GROUP BY 1 ORDER BY 1`,
      [from, to, employee],
    ),
    database.query(
      `SELECT status, COUNT(*)::int AS count
       FROM leads
       WHERE created_at >= $1 AND created_at < $2
       GROUP BY status ORDER BY status`,
      [from, to],
    ),
    database.query(
      `SELECT source, COUNT(*)::int AS count
       FROM leads
       WHERE created_at >= $1 AND created_at < $2
       GROUP BY source ORDER BY source`,
      [from, to],
    ),
    database.query(
      `SELECT stage, COUNT(*)::int AS count
       FROM deals
       WHERE archived_at IS NULL AND created_at >= $1 AND created_at < $2
       GROUP BY stage ORDER BY stage`,
      [from, to],
    ),
    database.query(
      `SELECT status, COUNT(*)::int AS count
       FROM property_reservations
       WHERE created_at >= $1 AND created_at < $2
       GROUP BY status ORDER BY status`,
      [from, to],
    ),
  ]);
  const lead = leads.rows[0];
  const customer = customers.rows[0];
  const deal = deals.rows[0];
  const visit = visits.rows[0];
  const reservation = reservations.rows[0];
  const task = tasks.rows[0];
  return {
    period: { from, to, days: Number(days) || 90 },
    totals: {
      leads: Number(lead.total),
      customers: Number(customer.total),
      new_customers: Number(customer.new_customers),
      properties: Number(properties.rows[0].total),
      deals: Number(deal.total),
      site_visits: Number(visit.total),
      reservations: Number(reservation.total),
      tasks: Number(task.total),
    },
    deals: {
      closed_won: Number(deal.closed_won),
      revenue: Number(deal.revenue),
      conversion: Number(lead.total) ? Number(deal.closed_won) / Number(lead.total) * 100 : 0,
    },
    site_visits: {
      pending: Number(visit.pending),
      assigned: Number(visit.assigned),
      confirmed: Number(visit.confirmed),
      completed: Number(visit.completed),
      cancelled: Number(visit.cancelled),
    },
    reservations: {
      pending: Number(reservation.pending),
      confirmed: Number(reservation.confirmed),
      cancelled: Number(reservation.cancelled),
    },
    tasks: {
      completed: Number(task.completed),
      pending: Number(task.pending),
    },
    monthly: {
      leads: monthlyLeads.rows.map((row) => ({ month: row.month, count: Number(row.count) })),
      bookings: monthlyBookings.rows.map((row) => ({ month: row.month, count: Number(row.count) })),
      revenue: monthlyRevenue.rows.map((row) => ({ month: row.month, revenue: Number(row.revenue) })),
    },
    distributions: {
      lead_statuses: leadStatuses.rows.map((row) => ({ status: row.status, count: Number(row.count) })),
      lead_sources: leadSources.rows.map((row) => ({ source: row.source, count: Number(row.count) })),
      property_statuses: propertyStatuses.rows.map((row) => ({ status: row.status, count: Number(row.count) })),
      property_types: propertyTypes.rows.map((row) => ({ type: row.property_type, count: Number(row.count) })),
      deal_stages: dealStages.rows.map((row) => ({ stage: row.stage, count: Number(row.count) })),
      reservation_statuses: reservationStatuses.rows.map((row) => ({ status: row.status, count: Number(row.count) })),
    },
    employee_performance: employeeRows.rows.map((row) => ({
      employee_id: row.id,
      employee_name: row.display_name,
      bookings: Number(row.bookings),
      reservations: Number(row.reservations),
      completed_tasks: Number(row.completed_tasks),
      revenue: Number(row.revenue),
    })),
  };
}

export async function getDashboardOverview({ database = pool } = {}) {
  const [metrics, pipeline, recentLeadResult, upcomingVisits, monthlyRevenue] = await Promise.all([
    database.query(
      `SELECT
         (SELECT COUNT(*)::int FROM leads) AS lead_count,
         (SELECT COUNT(*)::int FROM leads WHERE status = 'Qualified') AS qualified_count,
         (SELECT COUNT(*)::int FROM properties WHERE archived_at IS NULL AND is_demo = FALSE) AS property_count,
         (SELECT COUNT(*)::int FROM deals WHERE archived_at IS NULL AND stage NOT IN ('Closed Won', 'Won', 'Lost')) AS active_deal_count,
         (SELECT COUNT(*)::int FROM deals WHERE archived_at IS NULL AND stage = 'Negotiation') AS negotiation_count,
         (SELECT COALESCE(SUM(amount), 0) FROM deals WHERE archived_at IS NULL AND stage NOT IN ('Closed Won', 'Won', 'Lost')) AS pipeline_value,
         (SELECT COALESCE(SUM(amount), 0) FROM deals WHERE archived_at IS NULL AND stage IN ('Closed Won', 'Won')) AS closed_won_value`,
    ),
    database.query(
      `WITH latest_deals AS (
         SELECT DISTINCT ON (lead_id) lead_id, stage
         FROM deals
         WHERE archived_at IS NULL
         ORDER BY lead_id, updated_at DESC, created_at DESC, id DESC
       ),
       classified_leads AS (
         SELECT CASE
           WHEN l.status IN ('Closed Won', 'Converted') OR d.stage IN ('Closed Won', 'Won') THEN 'Won'
           WHEN l.status = 'Lost' OR d.stage = 'Lost' THEN NULL
           WHEN EXISTS (
             SELECT 1 FROM property_reservations r
             WHERE r.lead_id = l.id AND r.status IN ('Pending', 'Reserved', 'Payment Pending', 'Confirmed')
           ) OR (
             (l.status = 'Booked' OR d.stage = 'Booked')
             AND NOT EXISTS (SELECT 1 FROM property_reservations r WHERE r.lead_id = l.id)
           ) THEN 'Property booked'
           WHEN l.status = 'Negotiation' OR d.stage = 'Negotiation' THEN 'Negotiation'
           WHEN d.stage = 'Proposal' THEN 'Proposal'
           WHEN l.status IN ('Site Visit', 'Site Visit Scheduled') OR d.stage = 'Site Visit' OR EXISTS (
             SELECT 1 FROM site_visits v
             WHERE v.lead_id = l.id AND v.status NOT IN ('Cancelled')
           ) THEN 'Site visit'
           WHEN l.status IN ('New', 'Contacted', 'Qualified') OR d.stage IN ('New', 'Qualified') THEN 'New opportunities'
           ELSE NULL
         END AS stage
         FROM leads l
         LEFT JOIN latest_deals d ON d.lead_id = l.id
       )
       SELECT stage, COUNT(*)::int AS count
       FROM classified_leads
       WHERE stage IS NOT NULL
       GROUP BY stage`,
    ),
    listLeads({ page: 1, limit: 20, database }),
    database.query(
      `SELECT v.id, v.lead_id, v.starts_at, v.status, l.customer_name,
              COALESCE(p.name, v.property_snapshot->>'property_name') AS property_name,
              COALESCE(p.location, v.property_snapshot->>'location') AS location,
              COALESCE(p.city, '') AS city,
              assigned.display_name AS assigned_to_name
       FROM site_visits v
       JOIN leads l ON l.id = v.lead_id
       LEFT JOIN properties p ON p.id = v.property_id
       LEFT JOIN users assigned ON assigned.id = v.assigned_to
       WHERE v.starts_at >= NOW() AND v.status NOT IN ('Cancelled', 'Completed')
       ORDER BY v.starts_at ASC, v.id
       LIMIT 5`,
    ),
    database.query(
      `WITH months AS (
         SELECT generate_series(
           date_trunc('month', CURRENT_DATE) - INTERVAL '5 months',
           date_trunc('month', CURRENT_DATE),
           INTERVAL '1 month'
         ) AS month
       )
       SELECT to_char(months.month, 'YYYY-MM') AS month,
              COALESCE(SUM(d.amount), 0) AS revenue
       FROM months
       LEFT JOIN deals d
         ON d.stage IN ('Closed Won', 'Won')
        AND d.archived_at IS NULL
        AND date_trunc('month', d.updated_at) = months.month
       GROUP BY months.month
       ORDER BY months.month`,
    ),
  ]);
  const summary = metrics.rows[0];
  const stageCounts = new Map(pipeline.rows.map((row) => [row.stage, Number(row.count)]));
  const genericLeadNames = new Set([
    "name not provided",
    "new customer",
    "customer inquiry",
    "customer enquiry",
    "anonymous customer",
  ]);
  const recentLeads = recentLeadResult.leads
    .filter((lead) => {
      const name = String(lead.customer_name || "").trim().toLowerCase();
      const requirements = lead.requirements || {};
      return !genericLeadNames.has(name)
        || Boolean(requirements.location || requirements.preferred_location || requirements.property_type);
    })
    .slice(0, 4);
  return {
    metrics: {
      lead_count: Number(summary.lead_count),
      qualified_count: Number(summary.qualified_count),
      property_count: Number(summary.property_count),
      active_deal_count: Number(summary.active_deal_count),
      negotiation_count: Number(summary.negotiation_count),
      pipeline_value: Number(summary.pipeline_value),
      closed_won_value: Number(summary.closed_won_value),
    },
    pipeline: [
      { stage: "New opportunities", count: stageCounts.get("New opportunities") || 0 },
      { stage: "Site visit", count: stageCounts.get("Site visit") || 0 },
      { stage: "Proposal", count: stageCounts.get("Proposal") || 0 },
      { stage: "Negotiation", count: stageCounts.get("Negotiation") || 0 },
      { stage: "Property booked", count: stageCounts.get("Property booked") || 0 },
      { stage: "Won", count: stageCounts.get("Won") || 0 },
    ],
    recent_leads: recentLeads,
    upcoming_visits: upcomingVisits.rows,
    monthly_revenue: monthlyRevenue.rows.map((row) => ({
      month: row.month,
      revenue: Number(row.revenue),
    })),
  };
}
