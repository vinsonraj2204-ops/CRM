import { getDashboardOverview, getReportSummary } from "../services/reportService.js";

export async function getReports(request, response) {
  response.json({ success: true, data: await getReportSummary(request.query) });
}

export async function getDashboard(request, response) {
  response.json({ success: true, data: await getDashboardOverview() });
}
