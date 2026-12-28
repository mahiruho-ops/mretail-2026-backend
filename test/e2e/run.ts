// End-to-end runner: fresh test database, fake auth, two API instances (normal and tight rate limits), then node:test.
// Usage: npm run test:e2e [-- --test-name-pattern=<regex>]

import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import pg from "pg";
import { REFRESH_COOKIE, startFakeAuth } from "./fake-auth.ts";
import { startFakeRazorpay } from "./fake-razorpay.ts";

const ADMIN_USER_ID = "0000ad00-0000-4000-8000-000000000001";
const RAZORPAY_KEY_ID = "rzp_test_e2e";
const RAZORPAY_KEY_SECRET = "e2e-key-secret";
const RAZORPAY_WEBHOOK_SECRET = "e2e-webhook-secret";

const root = process.cwd();
const outDir = join(root, "dist-test");
const env = loadEnv();
const accessCookie = required("AUTH_ACCESS_COOKIE");
const testDatabaseUrl = process.env.TEST_DATABASE_URL ?? env.TEST_DATABASE_URL ?? withDatabase(required("DATABASE_URL"), "mretail_test");
const redisBase = (env.REDIS_URL ?? "redis://127.0.0.1:6379").replace(/\/\d+$/, "");

const children: ChildProcess[] = [];

void main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    stopChildren();
    process.exit(1);
  },
);

async function main(): Promise<number> {
  const databaseName = new URL(testDatabaseUrl).pathname.slice(1);
  if (!databaseName.endsWith("_test")) {
    throw new Error(`refusing to reset ${databaseName}: the test database name must end with _test`);
  }

  step(`resetting database ${databaseName}`);
  await resetDatabase(testDatabaseUrl, databaseName);
  await run(process.execPath, ["--experimental-strip-types", "src/db/migrate.ts"], { DATABASE_URL: testDatabaseUrl });

  step("compiling API to dist-test");
  await run(process.execPath, [
    join(root, "node_modules", "typescript", "bin", "tsc"),
    "-p", "tsconfig.build.json",
    "--outDir", outDir,
    "--incremental", "false",
    "--declaration", "false",
    "--sourceMap", "false",
  ]);

  step("flushing test redis databases 14 and 15");
  await flushRedis(`${redisBase}/15`);
  await flushRedis(`${redisBase}/14`);

  const auth = await startFakeAuth(accessCookie);
  const razorpay = await startFakeRazorpay(RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET);
  const mainPort = await freePort();
  const limitedPort = await freePort();
  const shared = {
    DATABASE_URL: testDatabaseUrl,
    AUTH_API_BASE: `${auth.url}/auth-api/api`,
    AUTH_ACCESS_COOKIE: accessCookie,
    AUTH_REFRESH_COOKIE: REFRESH_COOKIE,
    BASE_PATH: "mretail",
    TRUST_PROXY: "0",
    API_DOCS: "true",
    BILLING_ENFORCED: "true",
    PLATFORM_ADMIN_USER_IDS: ADMIN_USER_ID,
    RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET,
    RAZORPAY_API_BASE: `${razorpay.url}/v1`,
  };
  step(`starting API on ${mainPort} and rate-limited API on ${limitedPort}`);
  startApi("api-main", {
    ...shared,
    PORT: String(mainPort),
    REDIS_URL: `${redisBase}/15`,
    RATE_LIMIT_ANON_PER_MINUTE: "100000",
    RATE_LIMIT_USER_PER_MINUTE: "100000",
    RATE_LIMIT_POST_PER_MINUTE: "100000",
  });
  startApi("api-limited", {
    ...shared,
    PORT: String(limitedPort),
    REDIS_URL: `${redisBase}/14`,
    RATE_LIMIT_ANON_PER_MINUTE: "3",
    RATE_LIMIT_USER_PER_MINUTE: "5",
    RATE_LIMIT_POST_PER_MINUTE: "2",
  });
  await waitForHealth(mainPort);
  await waitForHealth(limitedPort);
  // Health checks count against the anonymous IP limit of the rate-limited API.
  await flushRedis(`${redisBase}/14`);

  step("running tests");
  const code = await run(
    process.execPath,
    ["--experimental-strip-types", "--test", "--test-concurrency=1", ...process.argv.slice(2), "test/e2e/*.test.ts"],
    {
      API_URL: `http://127.0.0.1:${mainPort}/mretail/api`,
      LIMITED_API_URL: `http://127.0.0.1:${limitedPort}/mretail/api`,
      AUTH_ACCESS_COOKIE: accessCookie,
      FAKE_AUTH_URL: auth.url,
      FAKE_RAZORPAY_URL: razorpay.url,
      TEST_DATABASE_URL: testDatabaseUrl,
      ADMIN_USER_ID,
      RAZORPAY_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET,
    },
    true,
  );

  stopChildren();
  await auth.close();
  await razorpay.close();
  if (code !== 0) console.log(`\nAPI logs: ${join(outDir, "api-main.log")} and ${join(outDir, "api-limited.log")}`);
  return code;
}

function startApi(name: string, extra: Record<string, string>): void {
  mkdirSync(outDir, { recursive: true });
  const log = createWriteStream(join(outDir, `${name}.log`));
  const child = spawn(process.execPath, [join(outDir, "main.js")], {
    cwd: root,
    env: { ...process.env, ...env, ...extra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  children.push(child);
}

async function waitForHealth(port: number): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/mretail/api/health`);
      if (response.ok) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`API on port ${port} did not become healthy; see the logs in ${outDir}`);
}

async function resetDatabase(url: string, name: string): Promise<void> {
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

async function flushRedis(url: string): Promise<void> {
  const mod = (await import("ioredis")) as unknown as { Redis?: new (url: string) => RedisLike; default: new (url: string) => RedisLike };
  const Redis = mod.Redis ?? mod.default;
  const client = new Redis(url);
  try {
    await client.flushdb();
  } finally {
    await client.quit();
  }
}

type RedisLike = { flushdb(): Promise<unknown>; quit(): Promise<unknown> };

function run(command: string, args: string[], extra: Record<string, string> = {}, inherit = false): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env: { ...process.env, ...env, ...extra },
      stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.stderr?.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (inherit) resolve(code ?? 1);
      else if (code === 0) resolve(0);
      else reject(new Error(`${args.join(" ")} failed:\n${output}`));
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function stopChildren(): void {
  for (const child of children) child.kill();
  children.length = 0;
}

function loadEnv(): Record<string, string> {
  const values: Record<string, string> = {};
  const path = join(root, ".env");
  if (existsSync(path)) {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq > 0) values[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
    }
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key in values) values[key] = value;
  }
  return values;
}

function required(key: string): string {
  const value = env[key] ?? process.env[key];
  if (!value) throw new Error(`${key} is required in .env`);
  return value;
}

function withDatabase(url: string, name: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${name}`;
  return parsed.toString();
}

function step(message: string): void {
  console.log(`\n> ${message}`);
}
