import {
  createTelegramEmployeeLinkCode,
  getTelegramEmployeeLinkStatus,
  unlinkTelegramEmployeeAccount,
} from "../services/telegramEmployeeService.js";

export async function getTelegramEmployeeLink(request, response) {
  response.json({
    success: true,
    data: await getTelegramEmployeeLinkStatus(request.auth.user.id),
  });
}

export async function postTelegramEmployeeLink(request, response) {
  response.status(201).json({
    success: true,
    data: await createTelegramEmployeeLinkCode(request.auth.user.id),
  });
}

export async function deleteTelegramEmployeeLink(request, response) {
  response.json({
    success: true,
    data: await unlinkTelegramEmployeeAccount(request.auth.user.id),
  });
}
