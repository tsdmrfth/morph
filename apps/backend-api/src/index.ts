import { createServer } from "node:http";
import { assert, result, uuid, type Client } from "../../build-worker/src/common.ts";

export interface IntakeOptions {
  client: Client;
  allowPublish?: boolean;
  /** Clarifying questions pause a request until the user answers. Off until the app can show them. */
  allowClarify?: boolean;
  head(platform: string, runtime: string): Promise<{ group: string; branch: string }>;
}

export function backendHandler({
  client,
  head,
  allowPublish = false,
  allowClarify = false,
}: IntakeOptions) {
  return async (request: Request): Promise<Response> => {
    const reply = (data: unknown, status = 200) =>
      Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

    try {
      const token = request.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1];

      if (!token) {
        return reply({ error: "unauthorized" }, 401);
      }

      const auth = await client.auth.getUser(token);

      if (auth.error || !auth.data.user) {
        return reply({ error: "unauthorized" }, 401);
      }

      const userId = auth.data.user.id;
      const path = new URL(request.url).pathname;

      if (request.method === "GET" && path === "/head") {
        const query = new URL(request.url).searchParams;
        const platform = query.get("platform");
        const runtime = query.get("runtime");

        assert(
          platform && ["ios", "android"].includes(platform) && runtime && runtime.length <= 100,
          "invalid_request",
        );

        const current = await head(platform, runtime);

        const mapped = result(
          await client
            .from("builds")
            .select("publication_result")
            .eq("eas_update_group_id", current.group)
            .eq("user_id", userId)
            .eq("runtime_version", runtime)
            .eq("platform", platform)
            .eq("status", "succeeded")
            .eq("publication_state", "published")
            .maybeSingle(),
        );

        const updateId = (mapped?.publication_result as { id?: string } | null)?.id;
        assert(updateId, "unmapped_head");

        return reply({ ...current, updateId, runtimeVersion: runtime });
      }

      if (request.method === "POST" && path === "/requests") {
        const raw = await request.text();

        if (Buffer.byteLength(raw) > 12000) {
          return reply({ error: "request_too_large" }, 413);
        }

        const body = JSON.parse(raw) as Record<string, unknown>;

        assert(
          body &&
            typeof body === "object" &&
            !Array.isArray(body) &&
            Object.keys(body).every((key) =>
              [
                "platform",
                "request",
                "runtimeVersion",
                "updateGroupId",
                "updateId",
                "embedded",
                "publish",
                "clarify",
              ].includes(key),
            ) &&
            [body.updateGroupId, body.updateId, body.embedded].filter((v) => v !== undefined)
              .length === 1 &&
            (body.updateGroupId === undefined || typeof body.updateGroupId === "string") &&
            (body.updateId === undefined || typeof body.updateId === "string") &&
            (body.embedded === undefined || body.embedded === true) &&
            (body.publish === undefined || typeof body.publish === "boolean") &&
            (body.clarify === undefined || typeof body.clarify === "boolean") &&
            typeof body.request === "string" &&
            body.request.trim() &&
            body.request.length <= 4000 &&
            typeof body.runtimeVersion === "string" &&
            body.runtimeVersion.length <= 100 &&
            ["ios", "android"].includes(body.platform as string),
          "invalid_request",
        );

        if (!body.embedded) {
          uuid((body.updateGroupId ?? body.updateId) as string);
        }

        if (body.publish && !allowPublish) {
          return reply({ error: "publishing_disabled" }, 403);
        }

        if (body.clarify && !allowClarify) {
          return reply({ error: "clarification_disabled" }, 403);
        }

        const current = await head(body.platform as string, body.runtimeVersion);

        if (body.updateId) {
          const mapped = result(
            await client
              .from("builds")
              .select("publication_result")
              .eq("eas_update_group_id", current.group)
              .eq("user_id", userId)
              .eq("runtime_version", body.runtimeVersion)
              .eq("platform", body.platform as string)
              .eq("status", "succeeded")
              .eq("publication_state", "published")
              .maybeSingle(),
          );

          if ((mapped?.publication_result as { id?: string } | null)?.id !== body.updateId) {
            return reply({ error: "device_update_required" }, 409);
          }
        }

        if (body.updateGroupId && current.group !== body.updateGroupId) {
          return reply({ error: "device_update_required" }, 409);
        }

        // An embedded launch has no update identity. The request is based on the user's own
        // mapped channel head; enqueue_agent_request still requires that head to be theirs.
        const enqueue = await client.rpc("enqueue_agent_request", {
          p_user_id: userId,
          p_group_id: current.group,
          p_runtime: body.runtimeVersion,
          p_platform: body.platform as string,
          p_request: body.request,
          ...(body.publish ? { p_publish: true } : {}),
          ...(body.clarify ? { p_clarify: true } : {}),
        });

        if (enqueue.error) {
          // A lost 202 leaves the request running. Let the retrying client re-attach to it.
          if (/pipeline_busy/.test(enqueue.error.message ?? "")) {
            const open = result(
              await client
                .from("agent_requests")
                .select("id")
                .eq("user_id", userId)
                .in("status", ["queued", "running", "publishing", "reconcile_required"])
                .maybeSingle(),
            );

            return reply({ error: "pipeline_busy", ...(open ? { requestId: open.id } : {}) }, 409);
          }

          throw new Error("pipeline_unavailable");
        }

        return reply({ requestId: enqueue.data }, 202);
      }

      if (request.method === "GET" && /^\/requests\/[a-f0-9-]+\/events$/i.test(path)) {
        const id = uuid(path.split("/")[2]!);
        const after = new URL(request.url).searchParams.get("after") ?? "0";
        assert(/^\d{1,15}$/.test(after), "invalid_request");

        const events = result(
          await client
            .from("request_events")
            .select("id,code,created_at")
            .eq("request_id", id)
            .eq("user_id", userId)
            .gt("id", Number(after))
            .order("id")
            .limit(100),
        );

        return reply({ events });
      }

      if (request.method === "GET" && /^\/requests\/[a-f0-9-]+$/i.test(path)) {
        const id = uuid(path.slice("/requests/".length));

        const read = async () =>
          result(
            await client
              .from("agent_requests")
              .select(
                "id,status,result_snapshot_id,result_build_id,error_code,created_at,updated_at",
              )
              .eq("id", id)
              .eq("user_id", userId)
              .maybeSingle(),
          );

        let row = await read();

        if (!row) {
          return reply({ error: "not_found" }, 404);
        }

        // A paused request also tells the app what is unclear (fixed words) and until when it can be answered.
        if (row.status === "awaiting_user") {
          const askedQuery = async () =>
            result(
              await client
                .from("request_clarifications")
                .select("reasons,awaiting_until")
                .eq("request_id", id)
                .eq("user_id", userId)
                .maybeSingle(),
            );

          const asked = await askedQuery();

          // Expiry is lazy: a question nobody touched since its deadline is still "awaiting_user" in the table.
          // End it here so the app never shows (or tries to answer) a dead question.
          if (asked && Date.parse(asked.awaiting_until) < Date.now()) {
            result(await client.rpc("expire_clarifications_locked"));
            row = (await read()) ?? row;

            if (row.status !== "awaiting_user") {
              return reply(row);
            }
          }

          return reply({ ...row, clarification: asked });
        }

        return reply(row);
      }

      if (request.method === "POST" && /^\/requests\/[a-f0-9-]+\/(answer|cancel)$/i.test(path)) {
        const [, , rawId, action] = path.split("/");
        const id = uuid(rawId!);

        if (!allowClarify) {
          return reply({ error: "clarification_disabled" }, 403);
        }

        const call =
          action === "answer"
            ? await (async () => {
                const raw = await request.text();
                assert(Buffer.byteLength(raw) <= 4000, "invalid_request");
                const body = JSON.parse(raw) as Record<string, unknown>;

                assert(
                  body &&
                    typeof body === "object" &&
                    !Array.isArray(body) &&
                    Object.keys(body).join() === "answer" &&
                    typeof body.answer === "string" &&
                    body.answer.trim() &&
                    body.answer.length <= 1000,
                  "invalid_request",
                );

                return client.rpc("answer_agent_request", {
                  p_request_id: id,
                  p_user_id: userId,
                  p_answer: body.answer,
                });
              })()
            : await client.rpc("cancel_agent_request", { p_request_id: id, p_user_id: userId });

        if (call.error) {
          if (/clarification_unavailable|invalid_answer/.test(call.error.message ?? "")) {
            return reply({ error: "clarification_unavailable" }, 409);
          }

          // Taking a paused request back needs a free channel; the question stays open.
          if (/pipeline_busy/.test(call.error.message ?? "")) {
            return reply({ error: "pipeline_busy" }, 409);
          }

          throw new Error("pipeline_unavailable");
        }

        return reply({ requestId: id }, 202);
      }

      return reply({ error: "not_found" }, 404);
    } catch (error) {
      const code = error instanceof Error ? error.message : "";

      if (["invalid_request", "invalid_uuid"].includes(code) || error instanceof SyntaxError) {
        return reply({ error: "invalid_request" }, 400);
      }

      // RPC details, source text and auth credentials never leave this adapter.
      return reply({ error: "pipeline_unavailable" }, 409);
    }
  };
}

/** Small bounded HTTP adapter. No public listener is started by importing this module. */
export function backendServer(options: IntakeOptions) {
  const handle = backendHandler(options);

  return createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;

      for await (const chunk of req) {
        bytes += chunk.length;

        if (bytes > 12000) {
          res.writeHead(413).end();

          return;
        }

        chunks.push(chunk);
      }

      const headers = new Headers();

      if (req.headers.authorization) {
        headers.set("authorization", req.headers.authorization);
      }

      const method = req.method ?? "GET";

      const request = new Request(new URL(req.url ?? "/", "http://localhost"), {
        method,
        headers,
        ...(method === "POST" ? { body: Buffer.concat(chunks).toString() } : {}),
      });

      const response = await handle(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    } catch {
      res.writeHead(500).end();
    }
  });
}
