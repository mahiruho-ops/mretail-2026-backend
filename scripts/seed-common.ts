// Shared by the seed scripts: reads .env, calls the running API as the logged-in user.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gstinCheckChar } from "../src/common/gst.ts";

const env = loadEnv();
const cookieName = env.AUTH_ACCESS_COOKIE;
const token = process.env.SEED_COOKIE?.trim();
export const api = (process.env.SEED_API_URL ?? `http://localhost:${env.PORT ?? "4000"}/${env.BASE_PATH ?? "mretail"}/api`).replace(/\/+$/, "");
export const today = localDay(new Date());

if (!cookieName) fail("AUTH_ACCESS_COOKIE is missing from .env");
if (!token) fail("set SEED_COOKIE to the value of the " + cookieName + " cookie after logging in through the Auth UI");

export function run(main: () => Promise<void>): void {
  void main().catch((error: unknown) => fail(error instanceof Error ? error.message : String(error)));
}

export async function post(path: string, resource: string, body: unknown) {
  const draft = await call("POST", `${path}/${resource}`, body);
  return call("POST", `${path}/${resource}/${draft.id}/post`);
}

export async function call(method: string, route: string, body?: unknown): Promise<any> {
  const response = await fetch(`${api}${route}`, {
    method,
    headers: { cookie: `${cookieName}=${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    const hint = response.status === 401 ? " (the cookie is missing, wrong or expired; copy it again from the browser)" : "";
    throw new Error(`${method} ${route} failed with ${response.status}${hint}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

export function demoGstin(stateCode = "27"): string {
  const first14 = `${stateCode}DEMO${randomBytes(4).toString("hex").toUpperCase()}`;
  return first14 + gstinCheckChar(first14);
}

export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function suffix(): string {
  return randomBytes(2).toString("hex").toUpperCase();
}

function loadEnv(): Record<string, string> {
  const values: Record<string, string> = {};
  const path = join(process.cwd(), ".env");
  if (existsSync(path)) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq > 0) values[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
  }
  for (const key of ["AUTH_ACCESS_COOKIE", "PORT", "BASE_PATH"]) {
    if (process.env[key]) values[key] = process.env[key]!;
  }
  return values;
}

function localDay(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
