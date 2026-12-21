import { createReservation, listReservations, updateReservation } from "../services/reservationService.js";
import {
  createTelegramAccountLink,
  createTelegramSiteVisitAccountLink,
} from "../services/telegramBookingService.js";
import { testTelegramBot } from "../services/telegramService.js";

export async function getReservations(request, response) {
  response.json({ success: true, data: await listReservations(request.query) });
}

export async function postReservation(request, response) {
  const reservation = await createReservation(request.body, request.auth.user.id);
  response.status(201).json({ success: true, data: reservation });
}

export async function patchReservation(request, response) {
  response.json({
    success: true,
    data: await updateReservation(request.params.id, request.body, request.auth.user.id),
  });
}

export async function postReservationTelegramLink(request, response) {
  const result = await createTelegramAccountLink(
    request.params.id,
    request.auth.user.id,
    (await testTelegramBot()).bot_username,
  );
  response.status(201).json({ success: true, data: result });
}

export async function postSiteVisitTelegramLink(request, response) {
  const result = await createTelegramSiteVisitAccountLink(
    request.params.id,
    request.auth.user.id,
    (await testTelegramBot()).bot_username,
  );
  response.status(201).json({ success: true, data: result });
}
