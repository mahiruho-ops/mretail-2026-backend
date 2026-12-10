import { readFileSync } from "node:fs";
import path from "node:path";

function loadAppVersion(): string {
  const candidates = [
    path.resolve(__dirname, "..", "..", "package.json"),
    path.resolve(process.cwd(), "package.json"),
  ];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // try next path
    }
  }
  return "0.0.0";
}

export const APP_VERSION = loadAppVersion();
