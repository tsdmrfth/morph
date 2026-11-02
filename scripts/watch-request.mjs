// Read-only operator view of the same safe events shown on the phone.
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { localServerEnv, root } from "./run-build-worker.mjs";

const labels = {
  request_queued: "İstek kuyruğa alındı", request_running: "Agent başladı",
  agent_sonnet: "Sonnet çalışıyor", agent_opus: "Opus ile onarılıyor",
  tool_list_dir: "Dosyalar listeleniyor", tool_read_file: "Kaynak okunuyor",
  tool_write_file: "Kaynak yazılıyor", static_check: "Statik kontrol",
  repair_static: "Kaynak onarılıyor", repair_compiler: "Derleme hatası onarılıyor",
  runner_validation: "İzole typecheck / export", snapshot_stored: "Snapshot kaydedildi",
  request_publishing: "Yayın kuyruğunda", build_export: "Yayın export'u hazırlanıyor",
  eas_publish: "EAS'e yayınlanıyor", request_succeeded: "Tamamlandı",
  request_failed: "Başarısız", request_reconcile_required: "Yayın uzlaştırması gerekiyor",
};
async function main() {
  const args = process.argv.slice(2);
  const once = args.includes("--once");
  const ids = args.filter(arg => arg !== "--once");
  if (ids.length > 1 || (ids[0] && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ids[0]))) {
    throw new Error("usage");
  }
  const env = localServerEnv();
  const { createClient } = createRequire(root + "packages/db/package.json")("@supabase/supabase-js");
  const client = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } });
  const evidence = JSON.parse(await readFile(root + "docs/mobile-publish-evidence.json", "utf8"));
  const owner = evidence.manifest.userId;
  let query = client.from("agent_requests").select("id").eq("user_id", owner);
  query = ids[0] ? query.eq("id", ids[0]) : query.order("created_at", { ascending: false }).limit(1);
  const selected = await query.single();
  if (selected.error || !selected.data) throw new Error("request_unavailable");
  const id = selected.data.id;
  console.log(`İstek: ${id}\nCanlı aşama logları · Ctrl+C ile çık\n`);
  let cursor = 0, previousStatus = "";
  while (true) {
    const state = await client.from("agent_requests").select("status").eq("id", id).eq("user_id", owner).single();
    if (state.error || !state.data) throw new Error("state_unavailable");
    let count;
    do {
      const log = await client.from("request_events").select("id,code,created_at")
        .eq("request_id", id).eq("user_id", owner).gt("id", cursor).order("id").limit(100);
      if (log.error) throw new Error("events_unavailable");
      for (const event of log.data) {
        const time = new Date(event.created_at).toLocaleTimeString("tr-TR", { timeZone: "Europe/Istanbul" });
        console.log(`${time}  ${labels[event.code] ?? "İş ilerliyor"}`);
        cursor = event.id;
      }
      count = log.data.length;
    } while (count === 100);
    if (state.data.status !== previousStatus) {
      previousStatus = state.data.status;
      console.log(`Durum: ${previousStatus}`);
    }
    if (once || ["succeeded", "failed", "reconcile_required"].includes(previousStatus)) break;
    await setTimeout(1000);
  }
}
main().catch(() => {
  console.error("Loglar okunamadı. Node 24.22.2, Supabase CLI proje erişimi ve request kimliğini kontrol et.");
  process.exitCode = 1;
});
