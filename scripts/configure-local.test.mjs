import assert from "node:assert/strict";
import test from "node:test";
import { repairLegacyPgAdminEmail } from "./configure-local.mjs";

test("replaces only the legacy pgAdmin email, including quoted values and CRLF", () => {
  for (const entry of ["admin@creator.local", "'admin@creator.local'", '"admin@creator.local"']) {
    const content = `POSTGRES_PASSWORD=example_secret\r\nPGADMIN_EMAIL=${entry}\r\nDATABASE_URL=postgresql://example\r\n`;
    assert.equal(repairLegacyPgAdminEmail(content), content.replace(entry, "admin@example.com"));
  }
});
test("preserves valid custom email and unrelated settings", () => {
  const original = "PGADMIN_EMAIL=developer@mydomain.org\nOTHER=admin@creator.local\n";
  assert.equal(repairLegacyPgAdminEmail(original), original);
});
test("migration is idempotent", () => {
  const updated = repairLegacyPgAdminEmail("PGADMIN_EMAIL=admin@creator.local # legacy\n");
  assert.equal(updated, "PGADMIN_EMAIL=admin@example.com # legacy\n");
  assert.equal(repairLegacyPgAdminEmail(updated), updated);
});
