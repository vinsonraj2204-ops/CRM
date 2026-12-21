import { archiveDeal, createDeal, listDealActivity, listDeals, updateDeal } from "../services/dealService.js";

export async function getDeals(request, response) {
  response.json({ success: true, data: await listDeals(request.query) });
}

export async function postDeal(request, response) {
  const deal = await createDeal(request.body, request.auth.user.id);
  response.status(201).json({ success: true, data: deal });
}

export async function patchDeal(request, response) {
  response.json({ success: true, data: await updateDeal(request.params.id, request.body, { userId: request.auth.user.id }) });
}

export async function deleteDeal(request, response) {
  await archiveDeal(request.params.id, request.auth.user.id);
  response.status(204).end();
}

export async function getDealActivity(request, response) {
  response.json({ success: true, data: { activities: await listDealActivity(request.params.id) } });
}
