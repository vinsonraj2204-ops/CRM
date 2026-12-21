import { HttpError } from "../errors.js";
import { createLead, listCustomers, listLeads, updateLead } from "../services/leadService.js";
import { createTelegramCustomerAccountLink } from "../services/telegramBookingService.js";
import { testTelegramBot } from "../services/telegramService.js";

export async function getCustomers(request, response) {
  response.json({ success: true, data: await listCustomers(request.query) });
}

export async function getLeads(request, response) {
  response.json({ success: true, data: await listLeads(request.query) });
}

export async function postLead(request, response) {
  response.status(201).json({ success: true, data: await createLead(request.body) });
}

export async function patchLead(request, response) {
  const lead = await updateLead(request.params.id, request.body);
  if (!lead) throw new HttpError(404, "Lead not found.", "LEAD_NOT_FOUND");
  response.json({ success: true, data: lead });
}

export async function postLeadTelegramLink(request, response) {
  const result = await createTelegramCustomerAccountLink(
    request.params.id,
    request.auth.user.id,
    (await testTelegramBot()).bot_username,
  );
  response.status(201).json({ success: true, data: result });
}
