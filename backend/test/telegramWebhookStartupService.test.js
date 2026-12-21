import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:1/test";
process.env.JWT_SECRET ||= "unit-test-jwt-secret-that-is-at-least-thirty-two-characters";
process.env.CRM_INTEGRATION_TOKEN ||= "unit-test-integration-secret-that-is-at-least-thirty-two-characters";

const { createTelegramWebhookSupervisor } = await import("../src/services/telegramWebhookStartupService.js");

test("production Telegram startup stays disabled when no public webhook URL is configured", () => {
  let requestCount = 0;
  let spawnCount = 0;
  const supervisor = createTelegramWebhookSupervisor({
    production: true,
    publicWebhookUrl: "",
    fetchImpl: async () => {
      requestCount += 1;
      return new Response("{}", { status: 200 });
    },
    spawnImpl: () => {
      spawnCount += 1;
      throw new Error("Production must not start ngrok.");
    },
    logger: { info() {}, warn() {}, error() {} },
  });

  supervisor.start();

  assert.equal(requestCount, 0);
  assert.equal(spawnCount, 0);
  supervisor.stop();
});

test("production Telegram startup registers the configured public URL without ngrok", async () => {
  const registeredUrls = [];
  let ngrokLookups = 0;
  const supervisor = createTelegramWebhookSupervisor({
    port: 4000,
    production: true,
    publicWebhookUrl: "https://shinecorex-api.onrender.com/api/webhooks/telegram",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/api/health")) return new Response("{}", { status: 200 });
      ngrokLookups += 1;
      throw new Error("Production must not probe a local ngrok agent.");
    },
    registerWebhook: async (url) => {
      registeredUrls.push(url);
      return { registered: true, changed: false, pending_update_count: 0, last_error: null };
    },
    logger: { info() {}, warn() {}, error() {} },
  });

  const result = await supervisor.runOnce();

  assert.equal(result.status, "ready");
  assert.deepEqual(registeredUrls, ["https://shinecorex-api.onrender.com/api/webhooks/telegram"]);
  assert.equal(ngrokLookups, 0);
  supervisor.stop();
});

test("Telegram startup uses the HTTPS ngrok URL targeting the CRM port", async () => {
  const registeredUrls = [];
  const supervisor = createTelegramWebhookSupervisor({
    port: 4000,
    apiUrl: "http://127.0.0.1:4040/api/tunnels",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/api/health")) return new Response("{}", { status: 200 });
      return new Response(JSON.stringify({
        tunnels: [{
          public_url: "https://new.ngrok-free.dev",
          config: { addr: "http://localhost:4000" },
        }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
    registerWebhook: async (url) => {
      registeredUrls.push(url);
      return {
        registered: true,
        changed: true,
        pending_update_count: 5,
        last_error: null,
      };
    },
    logger: { info() {}, warn() {}, error() {} },
  });

  const [result, duplicate] = await Promise.all([
    supervisor.runOnce(),
    supervisor.runOnce(),
  ]);

  assert.equal(result.status, "ready");
  assert.equal(duplicate.status, "ready");
  assert.deepEqual(registeredUrls, ["https://new.ngrok-free.dev/api/webhooks/telegram"]);
  await supervisor.runOnce();
  assert.equal(registeredUrls.length, 2);
  supervisor.stop();
});

test("Telegram startup retries an unavailable ngrok tunnel without spawning duplicates", async () => {
  let spawnCount = 0;
  let killCount = 0;
  const supervisor = createTelegramWebhookSupervisor({
    port: 4000,
    fetchImpl: async (url) => {
      if (String(url).endsWith("/api/health")) return new Response("{}", { status: 200 });
      throw new Error("local ngrok API unavailable");
    },
    spawnImpl: () => {
      spawnCount += 1;
      const child = new EventEmitter();
      child.kill = () => { killCount += 1; };
      return child;
    },
    logger: { info() {}, warn() {}, error() {} },
  });

  await assert.rejects(supervisor.runOnce(), (error) => error.code === "NGROK_TUNNEL_STARTING");
  await assert.rejects(supervisor.runOnce(), (error) => error.code === "NGROK_TUNNEL_STARTING");

  assert.equal(spawnCount, 1);
  supervisor.stop();
  assert.equal(killCount, 1);
});

test("Telegram startup creates the CRM tunnel through an available ngrok agent", async () => {
  let listRequests = 0;
  const createdTunnelRequests = [];
  const registeredUrls = [];
  const supervisor = createTelegramWebhookSupervisor({
    port: 4000,
    apiUrl: "http://127.0.0.1:4040/api/tunnels",
    fetchImpl: async (url, options = {}) => {
      if (String(url).endsWith("/api/health")) return new Response("{}", { status: 200 });
      if (options.method === "POST") {
        createdTunnelRequests.push(JSON.parse(options.body));
        return new Response("{}", { status: 201 });
      }
      listRequests += 1;
      const tunnels = listRequests === 1 ? [] : [{
        public_url: "https://new.ngrok-free.dev",
        config: { addr: "localhost:4000" },
      }];
      return new Response(JSON.stringify({ tunnels }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    },
    registerWebhook: async (url) => {
      registeredUrls.push(url);
      return { registered: true, changed: true, pending_update_count: 0, last_error: null };
    },
    spawnImpl: () => { throw new Error("should reuse the active agent API"); },
    logger: { info() {}, warn() {}, error() {} },
  });

  await assert.rejects(supervisor.runOnce(), (error) => error.code === "NGROK_TUNNEL_STARTING");
  const result = await supervisor.runOnce();

  assert.equal(result.status, "ready");
  assert.deepEqual(createdTunnelRequests, [{
    name: "shinecorex-crm-api-4000",
    addr: "localhost:4000",
    proto: "http",
    bind_tls: true,
  }]);
  assert.deepEqual(registeredUrls, ["https://new.ngrok-free.dev/api/webhooks/telegram"]);
  supervisor.stop();
});
