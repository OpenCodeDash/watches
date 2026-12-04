import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** Load .env if present. Secrets stay in the environment, never in code. */
export function loadEnv(path = ".env"): void {
  const file = resolve(path);
  if (!existsSync(file)) return;
  process.loadEnvFile(file);
}
