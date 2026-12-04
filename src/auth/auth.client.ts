import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppEnv } from "../config/env";
import type { AuthUser } from "../rate-limit/document-post.decorator";

type CookieResponse = {
  append?(name: string, value: string): void;
  setHeader(name: string, value: string | string[]): void;
};

@Injectable()
export class AuthClient {
  private readonly logger = new Logger(AuthClient.name);
  private readonly baseUrl: string;
  private readonly accessCookie: string;
  private readonly refreshCookie: string;

  constructor(config: ConfigService<AppEnv, true>) {
    this.baseUrl = config.get("AUTH_API_BASE", { infer: true });
    this.accessCookie = config.get("AUTH_ACCESS_COOKIE", { infer: true });
    this.refreshCookie = config.get("AUTH_REFRESH_COOKIE", { infer: true });
  }

  // Auth gives the access cookie the same lifetime as the token, so once it expires the browser
  // sends only the refresh cookie. A missing access cookie therefore also goes to refresh.
  async profile(cookie: string, response: CookieResponse): Promise<AuthUser | null> {
    const token = cookieValue(cookie, this.accessCookie);
    if (token) {
      const first = await this.verify(token);
      if (first.status === "ok") {
        return first.user;
      }
      if (first.status !== "expired") {
        return null;
      }
    } else if (this.refreshCookie && !cookieValue(cookie, this.refreshCookie)) {
      return null;
    }

    const refreshed = await this.refresh(cookie, response);
    if (!refreshed) {
      return null;
    }
    const next = cookieValue(refreshed, this.accessCookie);
    if (!next) {
      return null;
    }
    const second = await this.verify(next);
    return second.status === "ok" ? second.user : null;
  }

  private async verify(token: string): Promise<{ status: "ok"; user: AuthUser } | { status: "expired" } | { status: "invalid" }> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/auth/verify`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      this.logger.warn(error instanceof Error ? error.message : "auth verify failed");
      return { status: "invalid" };
    }

    if (response.status === 403 && (await isTokenExpired(response))) {
      return { status: "expired" };
    }
    if (!response.ok) {
      return { status: "invalid" };
    }
    const user = readUser(await response.json().catch(() => null));
    return user ? { status: "ok", user } : { status: "invalid" };
  }

  private async refresh(cookie: string, response: CookieResponse): Promise<string | null> {
    let authResponse: Response;
    try {
      authResponse = await fetch(`${this.baseUrl}/auth/refresh-token`, {
        method: "POST",
        headers: { cookie },
        signal: AbortSignal.timeout(5000),
      });
    } catch (error) {
      this.logger.warn(error instanceof Error ? error.message : "auth refresh failed");
      return null;
    }
    if (!authResponse.ok) {
      return null;
    }

    const setCookies = authResponse.headers.getSetCookie?.() ?? [];
    for (const setCookie of setCookies) {
      if (typeof response.append === "function") {
        response.append("Set-Cookie", setCookie);
      } else {
        response.setHeader("Set-Cookie", setCookie);
      }
    }
    return mergeCookies(cookie, setCookies);
  }
}

async function isTokenExpired(response: Response): Promise<boolean> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  return body?.error === "TOKEN_EXPIRED";
}

function readUser(body: unknown): AuthUser | null {
  if (!body || typeof body !== "object") {
    return null;
  }
  const record = body as Record<string, unknown>;
  const source = nestedRecord(record.user) ?? nestedRecord(record.data) ?? record;
  const id = text(source.user_id) || text(source.id);
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return null;
  }
  return {
    id,
    email: text(source.email) ?? "",
    fullName: text(source.full_name) ?? text(source.fullName) ?? "",
  };
}

function nestedRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function cookieValue(cookie: string, name: string): string | null {
  for (const part of cookie.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const value = part.slice(eq + 1).trim();
    return value || null;
  }
  return null;
}

function mergeCookies(cookie: string, setCookies: string[]): string {
  const jar = new Map<string, string>();
  for (const part of cookie.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name) jar.set(name, part.slice(eq + 1).trim());
  }
  for (const setCookie of setCookies) {
    const pair = setCookie.split(";")[0] ?? "";
    const eq = pair.indexOf("=");
    if (eq === -1) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) continue;
    if (!value) jar.delete(name);
    else jar.set(name, value);
  }
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}
