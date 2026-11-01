# Backend → agent → snapshot ve opsiyonel yayın

Güncel mobil/canlı log/yayın akışı [MOBILE-LIVE-REQUESTS.md](MOBILE-LIVE-REQUESTS.md)
içindedir. Aşağıdaki ilk kabul validation-only modunu anlatır.

2 Kasım 2026 güncellemesi. Branch `feat/expo-shell`, başlangıç `5be0383`.
Node `24.22.2`, pnpm `11.6.0`. Runner/controller/publisher sınırı ve S0'ın
committed shell/runtime/lock girdileri korunur. Adapter uygulaması eklenmedi.

## Davranış

`POST /requests`, Supabase `getUser(accessToken)` ile kullanıcıyı doğrular.
İstek yalnızca `request`, `updateGroupId`, `runtimeVersion`, `platform` kabul
eder; user ID veya base snapshot istemciden alınmaz. Trusted temiz publisher
workspace'inden salt okunur `channel:view` ile production'ın uyumlu head'i
okunur. Cihaz group'u farklıysa `409 device_update_required` döner.

`enqueue_agent_request` aynı group/runtime/platform/user için başarılı ve
published build'i bulur, snapshot ve build kimliklerini request'e sabitler.
Eksik/başarısız/render-failure eşleme veya unresolved publication reddedilir.
Son snapshot satırına göre base seçimi ve sessiz S0 fallback'i yoktur.
Bu kabul var olan yayınlanmış S0 eşlemesini kullanır.

RPC, request ve agent job'ı aynı transaction'da oluşturur. MVP'nin tek channel'ı
nedeniyle kanal genelinde backpressure uygulanır: queued/running request veya
job varken ikinci intake `409 pipeline_unavailable` alır; istemci tamamlanmayı
poll edip yeniden dener. Kabul edilmeyen istek için gizli job oluşturulmaz.
`enqueue_build` de aynı advisory lock ve request kontrolünü kullanır; operator
publish/rollback agent zinciriyle çakışamaz. Claim `SKIP LOCKED` ve mevcut
kullanıcı başına running unique index'ini korur.

Consumer bir agent job'ı boyunca parent download → scoped agent workspace →
statik validation → `validateInRunner` → immutable local seal/readSnapshot →
private Storage readback → DB child → terminal request zincirini tamamlar.
Agent üretiminden önce ve snapshot saklamadan önce EAS head yeniden kontrol
edilir; değişmiş base otomatik yeniden seçilmez. Typecheck self-repair önceki
Sonnet → Sonnet → Opus sözleşmesini kullanır. Runner ağ/credential sınırı aynı
kalır. Request `running` kaldığı sürece sıradaki iş engellenir.

Validation-only request (`publish_requested=false`) build job enqueue etmez. Bu
modda `succeeded`, yayınsız geçerli child'ın
kalıcılaşmasını ifade eder; EAS aktif sürümü veya cihaz kabulü anlamına gelmez.
Publish modu eklendi: açık server opt-in ve `publish:true` ile request terminali
publication/reconciliation sonuna taşınır; build handoff aynı transaction
içindedir. Canlı log endpoint'i de owner-scoped'dur.

`GET /requests/:id` authenticated kullanıcıya yalnızca kendi request durumu,
sonuç snapshot ID'si, kontrollü hata kodu ve zamanlarını döndürür. Prompt,
provider hatası, compiler tanısı veya Storage URL'si API cevabına yazılmaz.
HTTP adapter 12.000 byte sınırı uygular; yerel entry point yalnızca loopback'te
dinler. Public deployment bu kapsamda değildir.

## Immutable saklama ve başarısızlıklar

`storeChild` kaynak/lock hash'lerini, sıralı tam envanteri ve parent'ın
user/shell/runtime/lock eşleşmesini kontrol eder. Her object `upsert:false`
ile yazılır ve hash ile readback yapılır. Kaynak, lock, manifest ve validation
nesneleri doğrulanmadan DB satırı oluşmaz. DB'deki `snapshot_manifest_hash`
parent dahil manifest byte'larını sabitler; eski S0'da bu yeni alan null kalır.
Parent ilişkisi ayrıca insert trigger'ıyla korunur.

- Upload/readback hatası: valid DB satırı yazılmaz. Prefix silinmez; nesneler
  kayıtsız orphan olarak kalır ve ayrı operatör GC sürecini bekler.
- Aynı ID ile exact retry: mevcut object ancak aynı hash'teyse kabul edilir;
  çatışan byte asla overwrite edilmez. Farklı validation byte'ı da çatışmadır.
- DB insert cevabı kaybolursa aynı ID/manifest hash'ine sahip valid satır
  readback ile bulunursa devam edilir. Başka kimlik/içerik kabul edilmez.
- DB child oluşup request finalization başarısız olursa child geçmişte kalır;
  running claim veya belirsiz terminal cevap otomatik requeue edilmez.
  Operatör job/request/child hash'lerini uzlaştırmalıdır. Child aktif sayılmaz.
- Finalization başlamadan operasyonel hata request/job'ı generic
  `agent_pipeline_failed` ile failed yapar. Bu finalization da başarısızsa
  running claim kuyruğu fail-closed tutar. Otomatik lease takeover yoktur.

Content unique index kaldırıldı: aynı içerik farklı parent/request geçmişleriyle
saklanabilir. S0 dedup sorgusu yalnız parent'ı null olan seed'leri arar.
Mevcut S0 blob'ları ve eski build girdileri değiştirilmez.

## Şema ve hosted kabul durumu

Migration: `supabase/migrations/20261101120000_agent_intake.sql`.
`agent_requests` owner-read RLS, service-only RPC'ler, snapshot manifest hash'i,
parent guard ve ortak enqueue kilidi ekler. Migration hosted projeye uygulandı; DB tipleri `supabase gen types typescript --linked`
ile gerçek şemadan yeniden üretildi.

**Hosted kabul geçti (2 Kasım 2026):** Kullanıcının açık onayından sonra
migration uygulandı. Authenticated backend request → gerçek Sonnet (ilk deneme)
→ statik validation → ağ kapalı typecheck/iOS export → private Storage ve DB
child → polling/readback zinciri tamamlandı. Child
`b204eba3-9dd9-4cec-888d-885c153e665f`; parent kalıcı S0'dır. Request/job succeeded,
child için build yok, EAS head değişmedi. Gerçek Storage duplicate create-only
upload 409 ile reddedildi; tüm hosted ve yerel hash'ler tekrar doğrulandı.
Kanıt: [agent-backend-evidence.json](agent-backend-evidence.json). Export iki
artifact / 2.333.974 byte; native manifest hash'i S0 ile aynı.

Önceki otomatik inceleme engeli kullanıcı onayıyla çözüldü. Geçici test owner
session'ı script finally'sinde yalnız local scope ile kapatıldı. EAS yayını ve
Fly.io deployment yapılmadı. Mobil RequestOverlay henüz API'ye bağlı değil ve
request-submit düğmesi disabled; bu kabul telefondan uçtan uca kullanım değildir.

## Komutlar

```bash
export PATH=/private/tmp/sprout-node/node_modules/node/bin:$PATH
pnpm --config.verify-deps-before-run=false lint
pnpm --config.verify-deps-before-run=false typecheck
node --test apps/agent-worker/test/*.test.ts apps/backend-api/test/*.test.ts packages/validation/test/*.test.ts apps/build-worker/test/*.test.ts
pnpm --filter @morph/agent-worker test:queue
pnpm --filter @morph/shell test
node scripts/verify-agent-backend-local.mjs
```

Queue testi kendi ağsız PostgreSQL 17 container'ını oluşturur ve finally'de
siler; Docker erişimi gerekir. Migration/RPC/claim testleri gerçek PostgreSQL'de
çalışır; auth schema fixture'dır ve Storage servisi içermez.
Yerel backend regresyonu önce mevcut sayaç artifact'ını beklenen manifest
hash'iyle `readSnapshot` üzerinden doğrular. Önceki onaylı model çıktısı scoped
araçlarla replay edilir; **yeni Anthropic çağrısı yapılmaz**. Backend handler,
consumer, statik kontroller, seal/readback ve gerçek Docker typecheck/iOS export
çalışır; auth/DB/Storage/EAS açık test double'larıdır. Kanıt
`docs/agent-backend-local-evidence.json` hosted kabulün yerine geçmez.

Migration ve hosted tip üretimi tamamlandı. Yerel
operator servisleri için:

```bash
export MORPH_HEAD_SHELL_COMMIT=1110a4b59566544c10d3166e9caa54b242b94f8c
pnpm agent-backend serve
AGENT_AUTH_MODE=subscription pnpm agent-backend once --local-subscription
```

Deploy/general kullanıcı için `api_key` modu zorunludur; subscription yalnız
explicit yerel operator seçeneğidir. `USER` CLI keychain erişimi için korunur.
Entry point trusted publisher tooling kurar ve yalnız EAS read komutu sunar;
runner snapshot kodunu aynı publisher'da çalıştırmaz.

Gerçek hosted kabul script'i `scripts/accept-agent-backend.mjs`'dir. S0 sahibine
ait access token'ı yalnız env'de `MORPH_ACCEPTANCE_ACCESS_TOKEN` olarak alabilir.
`--local-owner-session` açık operator seçeneği, mevcut S0 sahibi için admin
magic-link hash'ini bellekte üretip e-posta göndermeden geçici bir test oturumu
açar; parola değiştirmez. Finally'de `signOut(token, "local")` yalnız bu yeni
oturumu kapatır; telefondaki mevcut oturuma global logout uygulanmaz. Token,
refresh token ve link dosyaya veya çıktıya yazılmaz.

Bu oturumdaki açık hosted onayıyla `--local-owner-session` seçeneği kullanıldı.
Aynı sayaç isteği gerçek yerel subscription/SDK ile üretildi, izole doğrulandı ve
DB/private Storage'a yazıldı. API polling ve hash readback geçti. Çıktı
`docs/agent-backend-evidence.json` içindedir. Gerçek kabul komutu:

```bash
AGENT_AUTH_MODE=subscription node scripts/accept-agent-backend.mjs --local-owner-session
node scripts/verify-agent-backend-hosted.mjs
```

İlk komut tekrar çalıştırılırsa yeni ücret/kota kullanımı, request/job ve child
oluşturur; sonraki salt okunur readback ve beklenen duplicate-conflict kontrolü
için ikinci komut kullanılmalıdır. Yeni yayın veya build enqueue edilmez.
