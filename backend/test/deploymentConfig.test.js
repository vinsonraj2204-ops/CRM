import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const backendRoot = fileURLToPath(new URL("../", import.meta.url));

test("production CORS allows only explicitly configured frontend origins", () => {
  const origins = execFileSync(process.execPath, [
    "--input-type=module",
    "-e",
    'import { config } from "./src/config.js"; process.stdout.write(JSON.stringify(config.corsOrigins));',
  ], {
    cwd: backendRoot,
    env: {
      ...process.env,
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://test:test@127.0.0.1:1/test",
      JWT_SECRET: "test-jwt-secret-that-is-long-enough-for-config",
      CRM_INTEGRATION_TOKEN: "test-integration-token-that-is-long-enough",
      CORS_ORIGINS: "https://crm.example.com,https://preview.example.com",
    },
    encoding: "utf8",
  });

  assert.deepEqual(JSON.parse(origins), [
    "https://crm.example.com",
    "https://preview.example.com",
  ]);
});
