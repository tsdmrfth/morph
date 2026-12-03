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

function fixture(allowPublish = false) {
  let mapped: unknown = null;
  let busy = false;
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
        maybeSingle: async () => ({ data: mapped, error: null }),
      };

      return query;
    },
  };

  let current = group;

  return {
    calls,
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
