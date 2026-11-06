// Test double only: exercises the real client-facing workflow without hosted writes.
import type { Client } from "../../build-worker/src/common.ts";

export class MemoryService {
  rows = new Map<string, Record<string, unknown>[]>();

  objects = new Map<string, Buffer>();

  uploads = 0;

  failAt = Infinity;

  failFinish = false;

  readCorrupt = "";

  insertErrorAfterWrite = false;

  storage = {
    from: () => ({
      upload: async (key: string, bytes: Buffer, options: { upsert: boolean }) => {
        if (options.upsert) {
          throw new Error("overwrite_not_allowed");
        }

        this.uploads++;

        if (this.uploads === this.failAt) {
          return { data: null, error: { code: "injected_failure" } };
        }

        if (this.objects.has(key)) {
          return { data: null, error: { code: "409" } };
        }

        this.objects.set(key, Buffer.from(bytes));

        return { data: {}, error: null };
      },
      download: async (key: string) => ({
        data: this.objects.has(key)
          ? new Blob([key === this.readCorrupt ? Buffer.from("corrupt") : this.objects.get(key)!])
          : null,
        error: this.objects.has(key) ? null : { code: "404" },
      }),
    }),
  };

  auth = {
    getUser: async (token: string) => ({
      data: { user: token === "fixture" ? { id: this.owner } : null },
      error: null,
    }),
  };

  owner = "";

  from(table: string) {
    const filters: [string, unknown][] = [];
    let inserted: Record<string, unknown> | undefined;

    const response = (single: boolean) => {
      const rows = this.rows.get(table) ?? [];

      if (inserted) {
        const row = { parent_snapshot_id: null, snapshot_manifest_hash: null, ...inserted };
        rows.push(row);
        this.rows.set(table, rows);

        if (this.insertErrorAfterWrite) {
          this.insertErrorAfterWrite = false;

          return { data: null, error: { code: "lost_insert_response" } };
        }

        return { data: single ? row : [row], error: null };
      }

      const found = rows.filter((row) => filters.every(([key, value]) => row[key] === value));

      return { data: single ? (found[0] ?? null) : found, error: null };
    };

    const query = {
      select: () => query,
      eq: (key: string, value: unknown) => {
        filters.push([key, value]);

        return query;
      },
      is: (key: string, value: unknown) => {
        filters.push([key, value]);

        return query;
      },
      insert: (row: Record<string, unknown>) => {
        inserted = row;

        return query;
      },
      single: async () => response(true),
      maybeSingle: async () => response(true),
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve(response(false)).then(resolve),
    };

    return query;
  }

  rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === "append_request_event") {
      return { data: null, error: null };
    }

    if (name === "enqueue_agent_request") {
      this.rows.set("agent_requests", [
        {
          id: "77777777-7777-4777-8777-777777777777",
          user_id: args.p_user_id,
          status: "queued",
          request_text: args.p_request,
          expected_group_id: args.p_group_id,
          base_build_id: this.rows.get("builds")![0]!.id,
          base_snapshot_id: this.rows.get("builds")![0]!.snapshot_id,
        },
      ]);

      return { data: "77777777-7777-4777-8777-777777777777", error: null };
    }

    if (name === "claim_agent_job") {
      const request = this.rows.get("agent_requests")?.find((row) => row.status === "queued");

      if (!request) {
        return { data: [], error: null };
      }

      request.status = "running";

      return {
        data: [
          {
            id: "88888888-8888-4888-8888-888888888888",
            user_id: request.user_id,
            type: "agent",
            status: "running",
            payload: { requestId: request.id },
          },
        ],
        error: null,
      };
    }

    if (name === "finish_agent_job") {
      if (this.failFinish) {
        return { data: null, error: { code: "injected_failure" } };
      }

      const request = this.rows.get("agent_requests")![0]!;
      request.status = args.p_snapshot_id ? "succeeded" : "failed";
      request.result_snapshot_id = args.p_snapshot_id ?? null;
      request.error_code = args.p_error_code ?? null;

      return { data: null, error: null };
    }

    throw new Error(`unsupported_fixture_rpc:${name}`);
  };

  get client() {
    return this as unknown as Client;
  }
}
