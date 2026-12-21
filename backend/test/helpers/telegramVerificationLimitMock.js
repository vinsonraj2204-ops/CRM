export function withTelegramVerificationLimits(database) {
  const limits = new Map();
  return {
    ...database,
    async query(statement, values = []) {
      if (statement.includes("INSERT INTO telegram_verification_limits")) {
        const key = `${values[0]}:${values[1]}`;
        const now = new Date(values[2]);
        const existing = limits.get(key);
        const expired = existing?.locked_until && new Date(existing.locked_until) <= now;
        const attempts = expired
          ? 1
          : existing
            ? existing.attempts + 1
            : Math.max(1, Number(values[5] || 0) + 1);
        const lockedUntil = existing?.locked_until && new Date(existing.locked_until) > now
          ? existing.locked_until
          : attempts >= Number(values[3])
            ? new Date(now.getTime() + Number(values[4])).toISOString()
            : null;
        const row = { attempts, locked_until: lockedUntil };
        limits.set(key, row);
        return { rowCount: 1, rows: [{ ...row }] };
      }
      if (statement.includes("DELETE FROM telegram_verification_limits")) {
        limits.delete(`${values[0]}:${values[1]}`);
        return { rowCount: 1, rows: [] };
      }
      if (statement.includes("FROM telegram_verification_limits")) {
        const row = limits.get(`${values[0]}:${values[1]}`);
        return { rowCount: row ? 1 : 0, rows: row ? [{ ...row }] : [] };
      }
      return database.query(statement, values);
    },
  };
}
