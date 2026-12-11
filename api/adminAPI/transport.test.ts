// transport.test.ts -- pins the HTTP behaviour of sendAdminMessage (axios)
//
// Uses the real axios HTTP adapter against a throwaway local server, so the
// test exercises URL building, params serialisation, body encoding and error
// shape exactly as they reach the ACA-Py admin API.

import http from "node:http";
import { AddressInfo } from "node:net";

const sendAdminMessage = require("./transport");

interface Seen {
  method: string;
  url: string;
  contentType: string | undefined;
  body: string;
}

let server: http.Server;
let base: string;
let seen: Seen[] = [];
const ORIGINAL_AGENTADDRESS = process.env.AGENTADDRESS;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({
        method: req.method,
        url: req.url,
        contentType: req.headers["content-type"],
        body,
      });
      if (req.url.startsWith("/fail")) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ reason: "boom" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, path: req.url }));
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (ORIGINAL_AGENTADDRESS === undefined) {
    delete process.env.AGENTADDRESS;
  } else {
    process.env.AGENTADDRESS = ORIGINAL_AGENTADDRESS;
  }
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  seen = [];
  process.env.AGENTADDRESS = base;
});

it("returns response.data for a GET with no params", async () => {
  const data = await sendAdminMessage("get", "/ledger/taa", {}, {});
  expect(data).toEqual({ ok: true, path: "/ledger/taa" });
  expect(seen).toHaveLength(1);
  expect(seen[0].method).toBe("GET");
  expect(seen[0].url).toBe("/ledger/taa");
});

it("serialises params into the query string", async () => {
  await sendAdminMessage(
    "post",
    "/connections/create-invitation",
    {
      alias: "Single-Use Invitation",
      auto_accept: false,
      multi_use: true,
      did: "did:sov:abc",
      skip: undefined,
      empty: null,
    },
    {}
  );
  expect(seen[0].method).toBe("POST");
  // axios 1.x omits null params (0.28 sent "empty="). Only
  // adminAPI/connections.ts queryConnections defaults params to null, and it
  // has no callers; ACA-Py treats an absent filter as "no filter", so
  // omitting is the intended behaviour.
  expect(seen[0].url).toBe(
    "/connections/create-invitation?alias=Single-Use+Invitation&auto_accept=false&multi_use=true&did=did:sov:abc"
  );
});

it("sends data as a JSON body", async () => {
  const payload = { connection_id: "c-1", comment: "hi", attrs: [1, 2] };
  await sendAdminMessage("post", "/issue-credential/send", {}, payload);
  expect(seen[0].contentType).toMatch(/^application\/json/);
  expect(JSON.parse(seen[0].body)).toEqual(payload);
});

it("sends the default empty data object as a JSON body on GET too", async () => {
  await sendAdminMessage("get", "/connections");
  expect(seen[0].url).toBe("/connections");
  expect(seen[0].body).toBe("{}");
  expect(seen[0].contentType).toMatch(/^application\/json/);
});

it("rethrows HTTP errors with the response attached", async () => {
  const err = await sendAdminMessage("get", "/fail", {}, {}).catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  expect(err.isAxiosError).toBe(true);
  expect(err.response.status).toBe(500);
  expect(err.response.data).toEqual({ reason: "boom" });
});

it("rejects when AGENTADDRESS is unset (default has no scheme)", async () => {
  delete process.env.AGENTADDRESS;
  const err = await sendAdminMessage("get", "/status", {}, {}).catch((e) => e);
  expect(err).toEqual(
    expect.objectContaining({ message: expect.stringMatching(/protocol/i) })
  );
  expect(seen).toHaveLength(0);
});

it("does not let a protocol-relative path escape AGENTADDRESS", async () => {
  // path is concatenated onto AGENTADDRESS; "//evil.example" must stay a path
  // on the configured host (CVE-2024-39338 class of bug).
  await sendAdminMessage("get", "//evil.example/x", {}, {});
  expect(seen).toHaveLength(1);
  expect(seen[0].url).toBe("//evil.example/x");
});
