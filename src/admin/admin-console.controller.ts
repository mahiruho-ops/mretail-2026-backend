import { Controller, Get, Res } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ApiExcludeController } from "@nestjs/swagger";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Public } from "../auth/public.decorator";
import { BypassSubscription } from "../billing/subscription.guard";
import type { AppEnv } from "../config/env";

const consoleDir = join(__dirname, "..", "..", "assets", "admin-console");

const headers = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
  "X-Frame-Options": "DENY",
};

type PageResponse = {
  set(headers: Record<string, string>): void;
  send(body: string): void;
};

@ApiExcludeController()
@Controller("admin/console")
@Public()
@BypassSubscription()
export class AdminConsoleController {
  private pageHtml: string | null = null;
  private scriptText: string | null = null;
  private styleText: string | null = null;

  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  @Get()
  page(@Res() response: PageResponse): void {
    this.pageHtml ??= this.renderPage();
    send(response, "text/html; charset=utf-8", this.pageHtml);
  }

  @Get("console.js")
  script(@Res() response: PageResponse): void {
    this.scriptText ??= readFileSync(join(consoleDir, "console.js"), "utf8");
    send(response, "application/javascript; charset=utf-8", this.scriptText);
  }

  @Get("console.css")
  style(@Res() response: PageResponse): void {
    this.styleText ??= readFileSync(join(consoleDir, "console.css"), "utf8");
    send(response, "text/css; charset=utf-8", this.styleText);
  }

  private renderPage(): string {
    const base = `/${this.config.get("BASE_PATH", { infer: true })}/api`;
    const signin = this.config.get("ADMIN_SIGNIN_URL", { infer: true });
    return readFileSync(join(consoleDir, "index.html"), "utf8")
      .replaceAll("__BASE__", escapeHtml(base))
      .replaceAll("__SIGNIN__", escapeHtml(signin));
  }
}

function send(response: PageResponse, type: string, body: string): void {
  response.set({ ...headers, "Content-Type": type });
  response.send(body);
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
