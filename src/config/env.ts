export type AppEnv = {
  PORT: number;
  BASE_PATH: string;
  DATABASE_URL: string;
  REDIS_URL: string;
  AUTH_API_BASE: string;
  AUTH_ACCESS_COOKIE: string;
  AUTH_REFRESH_COOKIE: string;
  CLIENT_ORIGIN: string;
  TRUST_PROXY: number;
  API_DOCS: boolean;
  RATE_LIMIT_ANON_PER_MINUTE: number;
  RATE_LIMIT_USER_PER_MINUTE: number;
  RATE_LIMIT_POST_PER_MINUTE: number;
  BILLING_ENFORCED: boolean;
  PLATFORM_ADMIN_USER_IDS: string[];
  RAZORPAY_KEY_ID: string;
  RAZORPAY_KEY_SECRET: string;
  RAZORPAY_WEBHOOK_SECRET: string;
  RAZORPAY_API_BASE: string;
  ADMIN_SIGNIN_URL: string;
};

export function validateEnv(config: Record<string, unknown>): AppEnv {
  const port = Number(config.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer from 1 to 65535");
  }

  const basePath = String(config.BASE_PATH ?? "mretail")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!basePath || basePath.includes("/")) {
    throw new Error("BASE_PATH must be a single path segment");
  }

  const databaseUrl = String(config.DATABASE_URL ?? "").trim();
  if (!databaseUrl.startsWith("postgres://") && !databaseUrl.startsWith("postgresql://")) {
    throw new Error("DATABASE_URL must be a postgres connection string");
  }

  const authApiBase = String(config.AUTH_API_BASE ?? "http://localhost:5001/auth-api/api")
    .trim()
    .replace(/\/+$/, "");
  if (!authApiBase.startsWith("http://") && !authApiBase.startsWith("https://")) {
    throw new Error("AUTH_API_BASE must be an http(s) URL");
  }

  const accessCookie = String(config.AUTH_ACCESS_COOKIE ?? "").trim();
  if (!accessCookie || /[\s;]/.test(accessCookie)) {
    throw new Error("AUTH_ACCESS_COOKIE must be the Auth access-cookie name");
  }

  const refreshCookie = String(config.AUTH_REFRESH_COOKIE ?? "").trim();
  if (/[\s;]/.test(refreshCookie)) {
    throw new Error("AUTH_REFRESH_COOKIE must be the Auth refresh-cookie name");
  }

  const clientOrigin = String(config.CLIENT_ORIGIN ?? "http://localhost:5173")
    .trim()
    .replace(/\/+$/, "");
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(clientOrigin);
  } catch {
    throw new Error("CLIENT_ORIGIN must be an http(s) origin");
  }
  if (parsedOrigin.origin !== clientOrigin) {
    throw new Error("CLIENT_ORIGIN must be an origin with no path");
  }

  const redisUrl = String(config.REDIS_URL ?? "redis://127.0.0.1:6379").trim();
  if (!redisUrl.startsWith("redis://") && !redisUrl.startsWith("rediss://")) {
    throw new Error("REDIS_URL must be a redis connection string");
  }

  const adminIds = String(config.PLATFORM_ADMIN_USER_IDS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  for (const value of adminIds) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)) {
      throw new Error("PLATFORM_ADMIN_USER_IDS must be comma-separated Mahiruho user ids");
    }
  }

  const razorpayKeyId = String(config.RAZORPAY_KEY_ID ?? "").trim();
  const razorpayKeySecret = String(config.RAZORPAY_KEY_SECRET ?? "").trim();
  if (Boolean(razorpayKeyId) !== Boolean(razorpayKeySecret)) {
    throw new Error("RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set together");
  }
  const razorpayApiBase = String(config.RAZORPAY_API_BASE ?? "https://api.razorpay.com/v1")
    .trim()
    .replace(/\/+$/, "");
  if (!razorpayApiBase.startsWith("https://") && !razorpayApiBase.startsWith("http://")) {
    throw new Error("RAZORPAY_API_BASE must be an http(s) URL");
  }

  const adminSigninUrl = String(config.ADMIN_SIGNIN_URL ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (adminSigninUrl && !adminSigninUrl.startsWith("http://") && !adminSigninUrl.startsWith("https://")) {
    throw new Error("ADMIN_SIGNIN_URL must be an http(s) URL");
  }

  return {
    PORT: port,
    BASE_PATH: basePath,
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    AUTH_API_BASE: authApiBase,
    AUTH_ACCESS_COOKIE: accessCookie,
    AUTH_REFRESH_COOKIE: refreshCookie,
    CLIENT_ORIGIN: clientOrigin,
    TRUST_PROXY: proxyHops(config.TRUST_PROXY),
    API_DOCS: onOff(config.API_DOCS, "API_DOCS"),
    RATE_LIMIT_ANON_PER_MINUTE: positiveInt(config.RATE_LIMIT_ANON_PER_MINUTE, 60, "RATE_LIMIT_ANON_PER_MINUTE"),
    RATE_LIMIT_USER_PER_MINUTE: positiveInt(config.RATE_LIMIT_USER_PER_MINUTE, 300, "RATE_LIMIT_USER_PER_MINUTE"),
    RATE_LIMIT_POST_PER_MINUTE: positiveInt(config.RATE_LIMIT_POST_PER_MINUTE, 30, "RATE_LIMIT_POST_PER_MINUTE"),
    BILLING_ENFORCED: onOff(config.BILLING_ENFORCED, "BILLING_ENFORCED"),
    PLATFORM_ADMIN_USER_IDS: adminIds,
    RAZORPAY_KEY_ID: razorpayKeyId,
    RAZORPAY_KEY_SECRET: razorpayKeySecret,
    RAZORPAY_WEBHOOK_SECRET: String(config.RAZORPAY_WEBHOOK_SECRET ?? "").trim(),
    RAZORPAY_API_BASE: razorpayApiBase,
    ADMIN_SIGNIN_URL: adminSigninUrl,
  };
}

function proxyHops(value: unknown): number {
  const parsed = Number(value === undefined || value === "" ? 0 : value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error("TRUST_PROXY must be the number of proxy hops in front of the API, 0 when none");
  }
  return parsed;
}

function onOff(value: unknown, name: string): boolean {
  if (value === undefined || value === "" || value === "false") return false;
  if (value === "true") return true;
  throw new Error(`${name} must be true or false`);
}

function positiveInt(value: unknown, fallback: number, name: string): number {
  const parsed = Number(value ?? fallback);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}
