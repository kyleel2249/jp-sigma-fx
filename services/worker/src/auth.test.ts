import test from "node:test";
import assert from "node:assert/strict";
import worker from "./index.js";

test("protected API routes reject requests without a Firebase bearer token", async () => {
  const response = await worker.fetch(
    new Request("https://api.example.test/v1/me"),
    {} as never,
    {} as never,
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "unauthorized" });
});

test("health endpoint remains publicly available for deployment probes", async () => {
  const response = await worker.fetch(
    new Request("https://api.example.test/health"),
    {} as never,
    {} as never,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    service: "jp-sigma-fx-api",
    status: "ok",
    execution: "demo-only",
  });
});
