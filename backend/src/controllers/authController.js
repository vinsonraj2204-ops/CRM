import jwt from "jsonwebtoken";
import { HttpError } from "../errors.js";
import { authenticateUser } from "../services/userService.js";
import {
  registerAccount,
  requestPasswordReset,
  resendVerificationCode,
  resetPassword,
  verifyEmailCode,
} from "../services/authAccountService.js";
import { authEmailService } from "../services/authEmailService.js";
import { config } from "../config.js";

function sendSession(response, user, rememberMe = false) {
  const { auth_version: authVersion = 0, email_verification_required: _verificationRequired, ...publicUser } = user;
  const token = jwt.sign(
    { sub: user.id, av: authVersion },
    config.jwtSecret,
    { expiresIn: rememberMe ? "30d" : "8h", issuer: "shinecorex-api" },
  );
  response.json({ success: true, data: { token, user: publicUser } });
}

export async function login(request, response) {
  const user = await authenticateUser(request.body.email, request.body.password);
  if (user?.email_verification_required) {
    throw new HttpError(403, "Verify your email address before signing in.", "EMAIL_NOT_VERIFIED");
  }
  if (!user) throw new HttpError(401, "Email or password is incorrect.", "INVALID_CREDENTIALS");
  sendSession(response, user, request.body.remember_me);
}

export function getAuthConfiguration(_request, response) {
  response.json({
    success: true,
    data: {
      email_verification_configured: authEmailService.isConfigured(),
      providers: { google: false, microsoft: false },
    },
  });
}

export async function register(request, response) {
  authEmailService.ensureConfigured();
  const result = await registerAccount(request.body);
  response.status(202).json({
    success: true,
    data: { ...result, message: "We sent a verification code to your email address." },
  });
}

export async function resendVerification(request, response) {
  authEmailService.ensureConfigured();
  await resendVerificationCode(request.body.email);
  response.status(202).json({
    success: true,
    data: { message: "If the account needs verification, a new code has been sent." },
  });
}

export async function verifyEmail(request, response) {
  const user = await verifyEmailCode(request.body.email, request.body.code);
  sendSession(response, user);
}

export async function requestPasswordResetCode(request, response) {
  authEmailService.ensureConfigured();
  await requestPasswordReset(request.body.email);
  response.status(202).json({
    success: true,
    data: { message: "If an active account uses this email, a reset code has been sent." },
  });
}

export async function confirmPasswordReset(request, response) {
  const result = await resetPassword(request.body);
  response.json({
    success: true,
    data: { ...result, message: "Your password was updated. Sign in with your new password." },
  });
}

export function currentUser(request, response) {
  response.json({ success: true, data: request.auth.user });
}
