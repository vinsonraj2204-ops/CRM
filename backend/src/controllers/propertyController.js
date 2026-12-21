import { HttpError } from "../errors.js";
import { archiveProperty, createProperty, getProperty, listProperties, updateProperty } from "../services/propertyService.js";

function filtersFromQuery(query, activeOnly = false) {
  return {
    q: query.q,
    property_id: query.property_id,
    property_code: query.property_code,
    location: query.location,
    city: query.city,
    transaction_type: query.transaction_type,
    property_type: query.property_type,
    bhk: query.bhk === undefined ? undefined : Number(query.bhk),
    bathrooms: query.bathrooms === undefined ? undefined : Number(query.bathrooms),
    furnishing: query.furnishing,
    amenities: query.amenities,
    min_budget: query.min_budget === undefined ? undefined : Number(query.min_budget),
    max_budget: query.max_budget === undefined ? undefined : Number(query.max_budget),
    min_area: query.min_area === undefined ? undefined : Number(query.min_area),
    max_area: query.max_area === undefined ? undefined : Number(query.max_area),
    availability: activeOnly ? undefined : query.availability,
    page: query.page,
    limit: query.limit,
  };
}

export async function getProperties(request, response) {
  response.json({ success: true, data: await listProperties(filtersFromQuery(request.query)) });
}

export async function getIntegrationProperties(request, response) {
  response.json({
    success: true,
    data: await listProperties(filtersFromQuery(request.query), { activeOnly: true, excludeDemo: true }),
  });
}

export async function getIntegrationPropertyRecords(request, response) {
  response.json({
    success: true,
    data: await listProperties(filtersFromQuery(request.query), { excludeDemo: true }),
  });
}

export async function getPropertyById(request, response) {
  response.json({ success: true, data: await getProperty(request.params.id) });
}

export async function postProperty(request, response) {
  const property = await createProperty(request.body, request.auth.user.id);
  response.status(201).json({ success: true, data: property });
}

export async function patchProperty(request, response) {
  response.json({ success: true, data: await updateProperty(request.params.id, request.body) });
}

export async function deleteProperty(request, response) {
  await archiveProperty(request.params.id);
  response.status(204).end();
}

export function rejectIntegrationWrites(_request, _response, next) {
  return next(new HttpError(403, "The AI Agent cannot modify property inventory.", "FORBIDDEN"));
}
