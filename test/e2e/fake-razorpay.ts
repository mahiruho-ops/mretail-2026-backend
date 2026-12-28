import { createServer, type Server } from "node:http";

// Stands in for the Razorpay orders API. POST /v1/orders answers like Razorpay; GET /__orders lists what was created.

export type FakeRazorpay = {
  url: string;
  close(): Promise<void>;
};

export async function startFakeRazorpay(keyId: string, keySecret: string): Promise<FakeRazorpay> {
  const orders: Array<{ id: string; amount: number; currency: string; receipt: string }> = [];
  const expected = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
  const server: Server = createServer((request, response) => {
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    let text = "";
    request.on("data", (chunk) => (text += chunk));
    request.on("end", () => {
      const path = (request.url ?? "").split("?")[0];
      if (request.method === "GET" && path === "/__orders") {
        send(200, orders);
        return;
      }
      if (request.method === "POST" && path === "/v1/orders") {
        if (request.headers.authorization !== expected) {
          send(401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } });
          return;
        }
        const body = JSON.parse(text) as { amount: number; currency: string; receipt: string };
        const order = { id: `order_e2e${String(orders.length + 1).padStart(6, "0")}`, amount: body.amount, currency: body.currency, receipt: body.receipt };
        orders.push(order);
        send(200, { ...order, entity: "order", status: "created" });
        return;
      }
      send(404, { error: { description: "not found" } });
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake razorpay did not bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
