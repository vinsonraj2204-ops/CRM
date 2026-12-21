import { spawn } from "node:child_process";
import { config } from "../config.js";
import { ensureTelegramWebhook } from "./telegramService.js";

const webhookPath = "/api/webhooks/telegram";
function codedError(code, status = null) {
  const error = new Error(code);
  error.code = code;
  if (status !== null) error.status = status;
  return error;
}

function tunnelTargetsPort(tunnel, port) {
  const address = tunnel?.config?.addr;
  if (typeof address !== "string") return false;
  try {
    const parsed = new URL(address.includes("://") ? address : `http://${address}`);
    return Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80)) === port;
  } catch {
    return false;
  }
}

export function createTelegramWebhookSupervisor({
  port = config.port,
  production = process.env.NODE_ENV === "production",
  publicWebhookUrl = production ? config.telegramWebhookUrl : "",
  executable = process.env.NGROK_EXECUTABLE?.trim() || "ngrok",
  apiUrl = process.env.NGROK_API_URL?.trim() || "http://127.0.0.1:4040/api/tunnels",
  fetchImpl = globalThis.fetch,
  spawnImpl = spawn,
  registerWebhook = ensureTelegramWebhook,
  logger = console,
  pollIntervalMs = 60_000,
  retryBaseMs = 1_000,
  retryMaxMs = 30_000,
} = {}) {
  let processHandle = null;
  let timer = null;
  let inFlight = null;
  let stopped = true;
  let failureCount = 0;

  function startNgrok() {
    if (processHandle) return;
    try {
      const child = spawnImpl(executable, ["http", String(port), "--log=stderr"], {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      });
      let spawnFailed = false;
      let failureCode = "NGROK_PROCESS_EXITED";
      child.stderr?.on("data", (chunk) => {
        const diagnostic = String(chunk).toLowerCase();
        if (/authentication|authtoken|verified account/.test(diagnostic)) {
          failureCode = "NGROK_AUTHENTICATION_FAILED";
        } else if (/address already in use|failed to bind|web_addr/.test(diagnostic)) {
          failureCode = "NGROK_AGENT_CONFLICT";
        } else if (/failed to start tunnel|tunnel .*failed/.test(diagnostic)) {
          failureCode = "NGROK_TUNNEL_START_FAILED";
        }
      });
      processHandle = child;
      child.once("error", (error) => {
        spawnFailed = true;
        if (processHandle === child) processHandle = null;
        logger.error("ngrok tunnel process could not start.", {
          errorCode: error.code === "ENOENT" ? "NGROK_EXECUTABLE_NOT_FOUND" : "NGROK_START_FAILED",
        });
      });
      child.once("close", (code, signal) => {
        if (processHandle === child) processHandle = null;
        if (!stopped && !spawnFailed) {
          logger.warn("ngrok tunnel process exited.", {
            errorCode: failureCode,
            exitCode: Number.isInteger(code) ? code : null,
            signal: signal || null,
          });
        }
      });
      logger.info("Started the ngrok tunnel process for the CRM API.", { localPort: port });
    } catch (error) {
      processHandle = null;
      throw codedError(error?.code === "ENOENT" ? "NGROK_EXECUTABLE_NOT_FOUND" : "NGROK_START_FAILED");
    }
  }

  async function getPublicUrl() {
    let response;
    try {
      response = await fetchImpl(apiUrl, { signal: AbortSignal.timeout(3_000) });
    } catch {
      return { apiAvailable: false, publicUrl: null };
    }
    if (!response.ok) throw codedError("NGROK_API_UNAVAILABLE", response.status);
    let data;
    try {
      data = await response.json();
    } catch {
      throw codedError("NGROK_API_INVALID_RESPONSE");
    }
    if (!Array.isArray(data?.tunnels)) throw codedError("NGROK_API_INVALID_RESPONSE");
    const tunnel = data.tunnels.find((candidate) => (
      typeof candidate.public_url === "string"
      && candidate.public_url.startsWith("https://")
      && tunnelTargetsPort(candidate, port)
    ));
    return {
      apiAvailable: true,
      publicUrl: tunnel?.public_url?.replace(/\/+$/, "") || null,
    };
  }

  async function createNgrokTunnel() {
    let response;
    try {
      response = await fetchImpl(apiUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: `shinecorex-crm-api-${port}`,
          addr: `localhost:${port}`,
          proto: "http",
          bind_tls: true,
        }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      throw codedError("NGROK_TUNNEL_CREATE_FAILED");
    }
    if (!response.ok && response.status !== 409) {
      throw codedError("NGROK_TUNNEL_CREATE_FAILED", response.status);
    }
  }

  async function runOnce() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      let health;
      try {
        health = await fetchImpl(`http://127.0.0.1:${port}/api/health`, {
          signal: AbortSignal.timeout(3_000),
        });
      } catch {
        throw codedError("TELEGRAM_BACKEND_NOT_READY");
      }
      if (!health.ok) throw codedError("TELEGRAM_BACKEND_NOT_READY", health.status);

      let callbackUrl = publicWebhookUrl.trim().replace(/\/+$/, "");
      if (!callbackUrl) {
        const tunnel = await getPublicUrl();
        if (!tunnel.apiAvailable) {
          startNgrok();
          throw codedError("NGROK_TUNNEL_STARTING");
        }
        if (!tunnel.publicUrl) {
          await createNgrokTunnel();
          throw codedError("NGROK_TUNNEL_STARTING");
        }
        callbackUrl = new URL(webhookPath, tunnel.publicUrl).toString();
      }
      const result = await registerWebhook(callbackUrl);
      if (result.last_error) {
        logger.warn("Telegram reports a webhook delivery error.", {
          errorCode: "TELEGRAM_WEBHOOK_DELIVERY_FAILED",
          lastError: result.last_error,
          pendingUpdateCount: result.pending_update_count,
          webhookUrl: callbackUrl,
        });
      } else {
        logger.info(result.changed
          ? "Telegram webhook URL registered and verified."
          : "Telegram webhook URL verified; no registration change was needed.", {
          pendingUpdateCount: result.pending_update_count,
          webhookUrl: callbackUrl,
        });
      }
      return { status: "ready", callbackUrl, ...result };
    })();
    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  function schedule(delay) {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void cycle();
    }, delay);
    timer.unref?.();
  }

  async function cycle() {
    if (stopped) return;
    try {
      const result = await runOnce();
      failureCount = 0;
      schedule(result.status === "ready" ? pollIntervalMs : retryBaseMs);
    } catch (error) {
      failureCount += 1;
      const retryDelay = Math.min(retryBaseMs * (2 ** Math.min(failureCount - 1, 10)), retryMaxMs);
      logger.error("Telegram webhook startup check failed; retry scheduled.", {
        errorCode: error?.code || error?.name || "TELEGRAM_WEBHOOK_STARTUP_FAILED",
        httpStatus: error?.status || null,
        retryDelayMs: retryDelay,
      });
      schedule(retryDelay);
    }
  }

  function start() {
    if (!stopped) return;
    if (production && !publicWebhookUrl.trim()) {
      logger.warn("Telegram webhook supervisor is disabled in production until TELEGRAM_WEBHOOK_URL is configured.", {
        errorCode: "TELEGRAM_WEBHOOK_URL_NOT_CONFIGURED",
      });
      return;
    }
    stopped = false;
    void cycle();
  }

  function stop() {
    stopped = true;
    clearTimeout(timer);
    timer = null;
    if (processHandle) {
      const ownedProcess = processHandle;
      processHandle = null;
      ownedProcess.kill();
    }
  }

  return { start, stop, runOnce };
}

export const telegramWebhookSupervisor = createTelegramWebhookSupervisor();
