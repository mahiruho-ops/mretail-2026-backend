import { createServer, type Server } from "node:http";

// Stands in for the Mahiruho auth API. Access token `t-<uuid>` is that user. `expired-<uuid>` answers
// 403 TOKEN_EXPIRED, and a `mirai_refresh=<uuid>` cookie on refresh issues `t-<uuid>` as the access cookie.

export const REFRESH_COOKIE = "mirai_refresh";

export type FakeAuth = {
  url: string;
  close(): Promise<void>;
};

export async function startFakeAuth(accessCookie: string): Promise<FakeAuth> {
  let verifyCalls = 0;
  const server: Server = createServer((request, response) => {
    const send = (status: number, body: unknown, headers: Record<string, string | string[]> = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify(body));
    };
    const path = (request.url ?? "").split("?")[0];

    if (request.method === "GET" && path === "/__calls") {
      send(200, { verifyCalls });
      return;
    }
    if (request.method === "POST" && path === "/auth-api/api/auth/verify") {
      verifyCalls += 1;
      const token = (request.headers.authorization ?? "").replace(/^Bearer /, "");
      if (token.startsWith("expired-")) {
        send(403, { error: "TOKEN_EXPIRED" });
        return;
      }
      if (token.startsWith("t-")) {
        const id = token.slice(2);
        send(200, { user: { user_id: id, email: `${id.slice(0, 8)}@test.local`, full_name: `User ${id.slice(0, 8)}` } });
        return;
      }
      send(401, { error: "INVALID_TOKEN" });
      return;
    }
    if (request.method === "POST" && path === "/auth-api/api/auth/refresh-token") {
      const cookie = request.headers.cookie ?? "";
      const match = cookie.match(new RegExp(`(?:^|;\\s*)${REFRESH_COOKIE}=([^;]+)`));
      if (!match) {
        send(401, { error: "NO_REFRESH" });
        return;
      }
      send(200, { ok: true }, { "set-cookie": [`${accessCookie}=t-${match[1]}; Path=/; HttpOnly`] });
      return;
    }
    send(404, { error: "NOT_FOUND" });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake auth did not bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
