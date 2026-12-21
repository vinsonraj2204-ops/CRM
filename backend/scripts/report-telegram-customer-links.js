import { pool } from "../src/db/pool.js";
import { createTelegramCustomerLinkAudit } from "../src/services/telegramIdentityService.js";

try {
  const report = await createTelegramCustomerLinkAudit();
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Telegram customer-link audit failed.", {
    code: error?.code || error?.name || "DATABASE_ERROR",
    message: error?.message || "Unknown error",
  });
  process.exitCode = 1;
} finally {
  await pool.end();
}
