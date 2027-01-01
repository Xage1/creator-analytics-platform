import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

// Only migrate the legacy pgAdmin login; never modify database credentials.
export function repairLegacyPgAdminEmail(contents) {
  return contents.replace(
    /^(\s*(?:export\s+)?PGADMIN_EMAIL\s*=\s*)(?:admin@creator\.local|"admin@creator\.local"|'admin@creator\.local')([ \t]*(?:#[^\r\n]*)?)(?=\r?$)/gm,
    "$1admin@example.com$2",
  );
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const envPath = fileURLToPath(new URL("../.env", import.meta.url));
  const examplePath = fileURLToPath(new URL("../.env.example", import.meta.url));
  try {
    const original = readFileSync(envPath, "utf8");
    const updated = repairLegacyPgAdminEmail(original);
    if (updated !== original) {
      writeFileSync(envPath, updated, { mode: 0o600 });
      console.log("Replaced the legacy .local pgAdmin login. Existing database credentials unchanged.");
    } else {
      console.log("No legacy pgAdmin login found; .env unchanged.");
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    writeFileSync(envPath, readFileSync(examplePath), { mode: 0o600, flag: "wx" });
    console.log("Created root .env from template. Set unique local passwords before starting Docker.");
  }
}
