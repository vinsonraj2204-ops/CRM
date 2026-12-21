import { createCalendarEvent, listCalendarEvents, updateCalendarEvent } from "../services/calendarService.js";

export async function getCalendarEvents(request, response) {
  response.json({ success: true, data: { events: await listCalendarEvents(request.query) } });
}

export async function postCalendarEvent(request, response) {
  const event = await createCalendarEvent(request.body, request.auth.user.id);
  response.status(201).json({ success: true, data: event });
}

export async function patchCalendarEvent(request, response) {
  response.json({ success: true, data: await updateCalendarEvent(request.params.id, request.body) });
}
