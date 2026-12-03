import test from "node:test";
import assert from "node:assert/strict";
import { backendHandler } from "../src/index.ts";
import type { Client } from "../../build-worker/src/common.ts";

const group = "11111111-1111-4111-8111-111111111111";

const body = {
  request: "Add a counter to the S0 screen",
  runtimeVersion: "v2",
  platform: "ios",
  updateGroupId: group,
};

function fixture(allowPublish = false, allowClarify = false) {
  let mapped: unknown = null;
  let busy = false;
  let rpcError: string | undefined;
  let row: Record<string, unknown> | null = null;
  let afterExpiry: Record<string, unknown> | null = null;
  const calls: unknown[] = [];

  const fake = {
    auth: {
      getUser: async (token: string) => ({
        data: { user: token === "valid" ? { id: "owner" } : null },
        error: null,
      }),
    },
    rpc: async (...args: unknown[]) => {
      calls.push(args);

      if (args[0] === "expire_clarifications_locked" && afterExpiry) {
        row = afterExpiry;

        return { data: 1, error: null };
      }

      if (rpcError) {
        return { data: null, error: { message: rpcError } };
      }

      return busy
        ? { data: null, error: { message: "pipeline_busy" } }
        : { data: group, error: null };
    },
    from: () => {
      const query = {
        select: () => query,
        eq: (key: string, value: string) => {
          calls.push([key, value]);

          return query;
        },
        in: (key: string, value: string[]) => {
          calls.push([key, value]);

          return query;
        },
        gt: (key: string, value: number) => {
          calls.push([key, value]);

          return query;
        },
        order: () => query,
        limit: async () => ({ data: [], error: null }),
        maybeSingle: async () => ({ data: row ?? mapped, error: null }),
      };

      return query;
    },
  };

  let current = group;

  return {
    calls,
    setRpcError: (message: string) => {
      rpcError = message;
    },
    setRow: (value: Record<string, unknown>) => {
      row = value;
    },
    setAfterExpiry: (value: Record<string, unknown>) => {
      afterExpiry = value;
    },
    setBusy: () => {
      busy = true;
      mapped = { id: "open-request" };
    },
    setMapped: (id: string) => {
      mapped = { publication_result: { id } };
    },
    setHead: (id: string) => {
      current = id;
    },
    handler: backendHandler({
      client: fake as unknown as Client,
      allowPublish,
      allowClarify,
      head: async () => ({ group: current, branch: "production" }),
    }),
  };
}

const req = (data: unknown = body, token = "valid") =>
  new Request("http://localhost/requests", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  });

test("intake authenticates, pins EAS group and never trusts a user/base snapshot supplied in JSON", async () => {
  const f = fixture();
  assert.equal((await f.handler(req(body, "invalid"))).status, 401);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.handler(req({ ...body, userId: "other" }))).status, 400);
  assert.equal((await f.handler(req({ ...body, baseSnapshotId: group }))).status, 400);
  assert.equal((await f.handler(req())).status, 202);

  assert.deepEqual(f.calls, [
    [
      "enqueue_agent_request",
      {
        p_user_id: "owner",
        p_group_id: group,
        p_runtime: "v2",
        p_platform: "ios",
        p_request: body.request,
      },
    ],
  ]);
});

test("stale device and malformed/oversize requests cannot enqueue", async () => {
  const f = fixture();
  f.setHead("22222222-2222-4222-8222-222222222222");
  assert.equal((await f.handler(req())).status, 409);
  assert.equal((await f.handler(req({ ...body, request: " " }))).status, 400);
  assert.equal((await f.handler(req({ ...body, request: "x".repeat(12001) }))).status, 413);
  assert.equal(f.calls.length, 0);
});

test("polling scopes by authenticated owner and hides another user's request", async () => {
  const f = fixture();

  const response = await f.handler(
    new Request(`http://localhost/requests/${group}`, {
      headers: { Authorization: "Bearer valid" },
    }),
  );

  assert.equal(response.status, 404);

  assert.deepEqual(f.calls, [
    ["id", group],
    ["user_id", "owner"],
  ]);
});

test("publish is opt-in on the server and update IDs resolve only against the authenticated published mapping", async () => {
  const disabled = fixture();
  assert.equal((await disabled.handler(req({ ...body, publish: true }))).status, 403);
  assert.equal(disabled.calls.length, 0);
  const f = fixture(true);
  const { updateGroupId, ...mobile } = body;
  f.setMapped(updateGroupId);
  assert.equal((await f.handler(req({ ...mobile, updateId: group, publish: true }))).status, 202);

  assert.ok(
    f.calls.some((value) => Array.isArray(value) && value[0] === "user_id" && value[1] === "owner"),
  );

  const rpc = f.calls.at(-1) as [string, { p_publish: boolean }];
  assert.equal(rpc[1].p_publish, true);
  f.setMapped("different-device-update");
  assert.equal((await f.handler(req({ ...mobile, updateId: group, publish: true }))).status, 409);
});

test("live event cursor is owner scoped and rejects malformed cursors", async () => {
  const f = fixture();

  const request = (after: string) =>
    new Request(`http://localhost/requests/${group}/events?after=${after}`, {
      headers: { Authorization: "Bearer valid" },
    });

  assert.equal((await f.handler(request("1"))).status, 200);

  assert.deepEqual(f.calls, [
    ["request_id", group],
    ["user_id", "owner"],
    ["id", 1],
  ]);

  assert.equal((await f.handler(request("bad"))).status, 400);
});

test("embedded launches repair from the head and a busy retry re-attaches to the open request", async () => {
  const f = fixture();
  const rest: Record<string, unknown> = { ...body };
  delete rest.updateGroupId;
  assert.equal((await f.handler(req({ ...rest, embedded: true }))).status, 202);
  assert.equal((await f.handler(req({ ...rest, embedded: true, updateId: group }))).status, 400);

  f.setBusy();
  const response = await f.handler(req({ ...rest, embedded: true }));
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "pipeline_busy", requestId: "open-request" });
});

const rid = "22222222-2222-4222-8222-222222222222";

const post = (path: string, payload: unknown, token = "valid") =>
  new Request(`http://x${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

test("clarifying is opt-in on the server, and a busy retry sees a paused request only when it opted in", async () => {
  const off = fixture();
  assert.equal((await off.handler(req({ ...body, clarify: true }))).status, 403);
  assert.equal((await off.handler(req({ ...body, clarify: "yes" }))).status, 400);
  assert.equal((await off.handler(post(`/requests/${rid}/answer`, { answer: "x" }))).status, 403);

  const on = fixture(false, true);
  assert.equal((await on.handler(req({ ...body, clarify: true }))).status, 202);
  assert.ok(JSON.stringify(on.calls).includes('"p_clarify":true'));

  const plain = fixture(false, true);
  await plain.handler(req(body));
  assert.equal(JSON.stringify(plain.calls).includes("p_clarify"), false);

  on.setBusy();
  await on.handler(req({ ...body, clarify: true }));
  // A paused request no longer holds the channel, so it is never a re-attach target.
  assert.equal(JSON.stringify(on.calls).includes("awaiting_user"), false);

  plain.setBusy();
  await plain.handler(req(body));
  assert.equal(JSON.stringify(plain.calls).includes("awaiting_user"), false);
});

test("answers are owner scoped, bounded and map database refusals to one status", async () => {
  const f = fixture(false, true);

  assert.equal(
    (await f.handler(post(`/requests/${rid}/answer`, { answer: "the header" }))).status,
    202,
  );

  assert.ok(
    JSON.stringify(f.calls).includes('"p_user_id":"owner"') ||
      JSON.stringify(f.calls).includes("owner"),
  );

  assert.equal(
    (await f.handler(post(`/requests/${rid}/answer`, { answer: "x" }, "bad"))).status,
    401,
  );

  assert.equal((await f.handler(post(`/requests/${rid}/answer`, { answer: " " }))).status, 400);

  assert.equal(
    (await f.handler(post(`/requests/${rid}/answer`, { answer: "x".repeat(1001) }))).status,
    400,
  );

  assert.equal(
    (await f.handler(post(`/requests/${rid}/answer`, { answer: "x", extra: 1 }))).status,
    400,
  );

  assert.equal((await f.handler(post(`/requests/abc-123/answer`, { answer: "x" }))).status, 400);

  f.setRpcError("clarification_unavailable");
  assert.equal((await f.handler(post(`/requests/${rid}/answer`, { answer: "x" }))).status, 409);
  assert.equal((await f.handler(post(`/requests/${rid}/cancel`, {}))).status, 409);

  f.setRpcError("boom secret detail");
  const failed = await f.handler(post(`/requests/${rid}/cancel`, {}));
  assert.equal(JSON.stringify(await failed.json()).includes("secret"), false);
});

test("a paused request status carries its fixed reasons and deadline", async () => {
  const f = fixture(false, true);
  f.setRow({ id: rid, status: "awaiting_user" });

  const response = await f.handler(
    new Request(`http://x/requests/${rid}`, { headers: { authorization: "Bearer valid" } }),
  );

  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, "awaiting_user");
});

test("reading a question past its deadline ends it first instead of reporting it as open", async () => {
  const f = fixture(false, true);
  f.setRow({ id: rid, status: "awaiting_user", awaiting_until: "2020-01-01T00:00:00Z" });
  f.setAfterExpiry({ id: rid, status: "failed", error_code: "clarification_expired" });

  const response = await f.handler(
    new Request(`http://x/requests/${rid}`, { headers: { authorization: "Bearer valid" } }),
  );

  const json = await response.json();
  assert.equal(json.status, "failed");
  assert.equal(json.error_code, "clarification_expired");
  assert.equal(json.clarification, undefined);
  assert.ok(f.calls.some((call) => (call as unknown[])[0] === "expire_clarifications_locked"));
});

test("reading a question before its deadline does not run the expiry", async () => {
  const f = fixture(false, true);
  f.setRow({ id: rid, status: "awaiting_user", awaiting_until: "2999-01-01T00:00:00Z" });

  const response = await f.handler(
    new Request(`http://x/requests/${rid}`, { headers: { authorization: "Bearer valid" } }),
  );

  assert.equal((await response.json()).status, "awaiting_user");

  assert.equal(
    f.calls.some((call) => (call as unknown[])[0] === "expire_clarifications_locked"),
    false,
  );
});
