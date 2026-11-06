# Faz 3 — S0 ve build worker

**Faz 4 güncellemesi:** Güncel kod artık snapshot'ı ayrı, secretsız ve ağ kapalı
Docker runner'da export eder; EAS temiz committed publisher'dan çalışır.
Kurulum ve geçerli güven sınırı için [RUNNER-ISOLATION.md](RUNNER-ISOLATION.md)
esas alınır. Aşağıdaki Faz 3 kabul kaydı tarihsel kanıttır; yeni izolasyonun
cihaz/OTA kabulü olarak kullanılmaz. Sonraki yayınsız yerel agent snapshot kabulü
[AGENT-WORKER.md](AGENT-WORKER.md) içindedir; hosted agent/build zinciri henüz bağlanmadı.

1 Kasım 2026. Branch `feat/expo-shell`, başlangıç commit’i `9e99d0e`.

S0 private Storage’da altı create-only nesne ve `app_snapshots` satırı olarak
kalıcıdır. Kullanıcının birlikte/adım adım test talebi sonrasında **ilk çalışan
S0 worker yayını tamamlandı**; EAS group ve DB build/job eşlemesi doğrulandı.
Kullanıcı güncellemeyi indirip uyguladıktan sonra S0 ve beklenen update kimliğini
doğruladı. Kontrollü hata build’i `4355f9c5-966f-4c5f-bb88-f21385bdce31` ikinci
adım için yayınlandı; kullanıcının ekran görüntüsü fallback/Morph düğmesini,
kullanıcı onayı da panel erişimini ve hatalı update kimliğini doğruladı.
Republish build’i `23ac25e1-9c4c-4d96-9d0a-39775f437f21` tamamlandı; EAS’te zaten
oluşmuş yayın DB ile uzlaştırıldı. Kullanıcı ikinci cold restart sonrasında S0,
yeni republish update kimliği, Embedded=false ve Acil başlangıç=false değerlerini
doğruladı. **Faz 3 yerel cihaz kabulü tamamlandı; agent entegrasyonu başlatılmadı.**
Tam kabul kaydı: [MORPH-V2-WORKER-ACCEPTANCE.md](MORPH-V2-WORKER-ACCEPTANCE.md).

| Girdi / kayıt | Değer |
|---|---|
| Shell commit | `1110a4b59566544c10d3166e9caa54b242b94f8c` |
| Runtime | `morph-sdk58-v2` |
| Snapshot | `16c06b91-b746-42b2-9643-860699429b83` |
| Başarılı S0 build | `2f992980-a587-483e-8f0a-81b335a11718` |
| Yayın başlamadan failed/none olan ilk deneme | `d5199129-01aa-4367-a8c8-e52fcac2dc52` |
| Source manifest SHA-256 | `40324b3f700b2cc87475fa2d9001c9aafa4a6281d765556ec6d38a4f4f073493` |
| Lock SHA-256 | `328bb54010f7bbd351e62f14075d0cb8980d7524985afaf59ecaa9122076e50c` |
| Cihazda doğrulanmış çalışan worker/rollback group’u | `144c6d60-ca7b-4ee1-a6f5-da71e3ae4e7e` |
| Kullanıcının cihazda doğruladığı çalışan update | `01a19450-4294-7582-a1cf-b596b21c05e5` |
| Kontrollü hata group’u | `583379f5-0693-46da-9857-f0e6fd364b83` |
| Kullanıcının cihazda doğruladığı hatalı update | `01a19457-29c3-7570-96db-a7ba3273686b` |
| Şu an sunulan çalışan republish group’u | `d17fa62c-aaa6-4b71-ad7c-05286052fd95` |
| İki cold restart sonrası cihazda doğrulanan update | `01a19459-f9dd-76e2-bfb0-19de2e0e1dfc` |
| İlk yayın öncesi EAS group | `a7c9e227-c1d9-4fc5-b5fd-45f4d9a46407` |
| Son doğrulanmış cihaz update’i (worker yayını öncesi) | `01a19426-aebc-7008-a58a-e1498bc8ce05` |

Eski `a7c9e227...` group dirty kaynaktan gelir; yalnızca ilk yayın öncesi beklenen
hedef olarak kullanıldı ve S0’a geriye dönük eşlenmedi. Yeni group, kalıcı S0’a
bağlı başarılı worker build’ine aittir. Yayın yerel Node 24.22.2 worker girişinden
yapıldı; Linux Docker export zinciri ayrıca doğrulanmıştır.

İlk denemede EAS’in Git bulunmayan workspace için yazdığı root uyarısı JSON’dan
önce stdout’a geldi. Build yayın başlamadan failed/none oldu; production değişmedi.
EAS subprocess env’inde `EAS_PROJECT_ROOT` mutlak monorepo köküne sabitlendi.
Kurulu EAS NoVcs koduyla ağ gerektirmeyen regresyon testi ve gerçek izole workspace
channel sorgusu geçti. İlk deneme korunarak yeni build başarıyla yayınlandı.

Republish’in 27.2.0 JSON çıktısı normal publish/view’den farklı olarak nested
branch/runtime GraphQL nesneleri içerdi. Yayın EAS’te oluştu, parser hatasında
build `reconcile_required` kaldı ve kuyruk durdu. Yeni EAS manifestindeki launch
asset SHA-256, çalışan build’in HBC hash’iyle birebir doğrulandı; aynı group
`reconcile` ile aynı build’e kaydedildi. Tekrar yayın yapılmadı. Parser iki çıktı
biçimini de sıkı build mesajı/runtime/branch/platform kontrolleriyle destekler;
typecheck/lint ve 8 worker testi geçti. Böylece gerçek EAS-success/DB-mapping
kesintisi ve uzlaştırma yolu da doğrulandı. Güncel Docker image build’i ve ağ kapalı
Linux container’da 8 worker testi geçti (image `5d425fe7b89d`).

## Kalıcılık ve doğrulama

`snapshot_blobs/snapshots/{userId}/{snapshotId}/` altında `manifest.json`, tam kök
`pnpm-lock.yaml` ve `source/{user-app-relative-path}` nesneleri bulunur. Manifest
kimlikleri, shell/runtime ve sıralı kaynak SHA-256 envanterini içerir.
`sourceManifestHash` önceki kaynak envanteriyle aynı canonical JSON hash’idir.
Upload `upsert:false` kullanır; tüm nesneler geri okunup doğrulanmadan DB’de valid
snapshot oluşturulmaz. Tekrar kayıt aynı içerik satırını döndürmeden önce bütün
blob’ları yeniden doğrular. Yarım upload DB’de valid snapshot yaratmaz; sahipsiz
blob temizliği ayrıca yapılmalıdır.

DB snapshot girdilerinin ve build girdilerinin değişmesini trigger’larla reddeder.
Service-role operatörü Storage’ı teknik olarak değiştirebilir; worker her indirmede
manifest, sahiplik, yol, boyut, kaynak ve lock hash’lerini kontrol eder.

İki migration hosted projeye uygulandı; `packages/db` tipleri uzak şemadan
yeniden üretildi. `enqueue_build` build ve job’ı tek transaction’da oluşturur.
`claim_build_job`, `FOR UPDATE SKIP LOCKED` ve advisory lock kullanır. Tek
production channel için kullanıcılar arasında da aynı anda tek build çalışır;
mevcut kullanıcı başına running-job index’i ayrıca korunur. RPC’ler yalnızca
service-role’a açıktır; mobil istemcinin yazma yetkisi yoktur.

## Worker akışı

1. Build’de sabitlenen snapshot ve shell commit’ini doğrula; yalnızca allowlist’teki
   Git blob’larını yeni geçici workspace’e yaz. Yerel dirty dosya, `.env`, `.git`,
   üretilmiş native dizin veya başka worker kodu kopyalanmaz.
2. Node `24.22.2`, pnpm `11.6.0`, frozen lock ve kapalı lifecycle scriptleriyle kur.
   Bu Faz 3 sürümü kaynak/asset değişikliğini destekler; user-app package.json veya
   lockfile değişikliği `native_binary_required` olarak reddedilir.
3. Committed seed’in ve materialize edilmiş snapshot’ın Expo + RN autolinking
   çıktılarındaki paket/sürüm yüzeyini karşılaştır. Bu karşılaştırma committed
   baseline’a göredir; binary’den çıkarılmış bir native manifest attestasyonu değildir.
4. User-app, shell ve host typecheck; gerçek Expo export; tek dosya 32 MiB, toplam
   64 MiB ve 2.000 dosya sınırı; export SHA-256 envanteri. Her alt komutun süre ve
   çıktı boyutu sınırı vardır. İş sonunda geçici workspace temizlenir.
5. EAS `production` channel’ının gerçek branch mapping’ini ve uyumlu güncel
   group’unu oku. Rollout/paused channel veya değişen head reddedilir. İlk bootstrap
   sonrası eşlenmemiş bir EAS head’inden yeni üretim yapılmaz.
6. Branch, kontrol edilmiş artifact hash’leri ve native manifest hash’ini DB’ye
   kalıcılaştır; ardından EAS CLI `27.2.0` ile export edilen aynı `dist` dizinini
   `update --branch <mapped-branch> --environment production --skip-bundler
   --input-dir dist --platform ios --non-interactive --json` ile yayınla.
7. Sonucun build mesajı (`morph-build:<build-id>`), group/update kimliği,
   branch/runtime/platform’unu doğrula ve build/job sonucunu transaction’da yaz.

Public Supabase env değerleri ve kontrollü render hatası bayrağı build girdisidir.
İleride ortam değişse de export’un hangi değerlerle üretildiği bellidir. Faz 3'te
install/export alt süreçlerine server key veya EXPO_TOKEN env'i aktarılmıyordu;
bu tek başına filesystem izolasyonu değildi. Faz 4 hazırlığında ayrı Docker
runner, kapalı ağ ve temiz publisher ayrımı eklendi; güncel sınır ve komutlar
[RUNNER-ISOLATION.md](RUNNER-ISOLATION.md) içindedir. Agent'ın yayınsız doğrulama
yolu aynı runner sınırını kullanır; [AGENT-WORKER.md](AGENT-WORKER.md).

## EAS/DB arasındaki kesinti ve rollback

EAS ve DB atomik değildir. EAS çağrısından önce `publication_state=publishing`
ve immutable `publication_plan` kaydedilir. Çağrı başladıktan sonraki hata
`reconcile_required` bırakır. Worker ölürse running/publishing kaydı da yeni
claim’leri durdurur. **Otomatik lease expiry/retry veya yeniden publish yoktur.**
Export öncesi hata ise mapping oluşturmadan `failed/none` olur. Stale worker’ın
kesinlikle durduğu ve EAS sonucu operatörce doğrulanmadan durum temizlenmez.
Yayın gerçekleştiyse `reconcile` EAS’teki build mesajını ve hedef kimliklerini
kontrol edip özgün build’i tamamlar; yeni group üretmez. Yayın gerçekleşmediği
kesinleşen stale işler için otomatik kurtarma bu sürümde yoktur; kontrollü DB
operatör müdahalesi gerekir. Manuel EAS işlemleri worker ile eşzamanlı çalıştırılmaz.

`republish` yalnızca succeeded/published bir worker build’ini kaynak alır. Aynı
snapshot ve public env ile yeni build/job açar, EAS group’unu yeniden yayınlar ve
yeni kimliği yeni build’e kaydeder. Kaynak snapshot indirilmez veya yeniden export
edilmez; yalnızca sabit EAS tooling/config kurulumu yapılır. Kaynak build geçmişi
korunur. `apps/cli` admin arayüzü Faz 6’dadır; buradaki komutlar worker operatör
girişidir.

## Komutlar

Repo kökünde Node 24.22.2 kullan. Yerel adapter `.env` public ayarlarını okur;
server key yoksa bağlı Supabase CLI oturumundan yalnızca belleğe alır. Değerleri
dosyaya veya çıktıya yazmaz. Container’da CLI auth fallback yoktur: server key ve
`EXPO_TOKEN` runtime env olarak verilmelidir.

```bash
# Kalıcı kayıt; aynı S0 ile idempotent. User ID tek test kullanıcısının UUID’sidir.
pnpm build-worker s0 1110a4b <user-id>

# Yeni build/job açar; yayınlamaz.
pnpm build-worker enqueue <snapshot-id> <expected-current-group>

# Bir build’in girdileri üzerinde yayınsız install/native/typecheck/export kontrolü:
pnpm build-worker check 2f992980-a587-483e-8f0a-81b335a11718

# Gerçek hosted test: geçici hesap/kayıt/blob oluşturup temizler, EAS’e dokunmaz.
node scripts/verify-build-worker.mjs
pnpm --filter @morph/build-worker test
```

İlk otomatik onay reddi kullanıcıya açıklandı; kullanıcı testleri birlikte adım
adım yapmamızı istedi. İlk normal S0 yayını tamamlandı. Önce cihazda çalışan yeni
update doğrulanır; kontrollü hata ve geri dönüş adımlarına kullanıcıyla geçilir:

```bash
# Bir queued build’i alır ve production’a yayınlar:
pnpm build-worker once
# Uzun çalışan consumer (queued build varsa yayınlar):
pnpm build-worker poll

# Çalışan worker group’u cihazda doğrulandıktan sonra kontrollü hata:
pnpm build-worker enqueue <snapshot-id> <working-worker-group> --test-render-failure
pnpm build-worker once

# Fallback/panel ve hatalı update cihazda doğrulandıktan sonra:
pnpm build-worker republish <working-worker-build-id> <faulty-worker-group>
pnpm build-worker once

# Sadece kesintide EAS’te aynı build mesajıyla oluşmuş group doğrulandıktan sonra:
pnpm build-worker reconcile <unresolved-build-id> <actual-eas-group>
```

Republish sonrası cihaz yeniden başlatılır; gerekirse arka plan indirmesinden sonra
ikinci cold restart yapılır. Native panelde yeni republish update ID,
production/v2, embedded=false/emergency=false kaydedilir. Bu kabul bitmeden
agent entegrasyonuna geçilmez. [Faz 2 kanıtı](MORPH-V2-ACCEPTANCE.md) worker kabulü
yerine kullanılamaz.

Faz 3 controller image'ı repo kökünden `docker build -f apps/build-worker/Dockerfile -t
morph-build-worker:phase3 .` ile oluşturulur. Image kaynak Git geçmişini veya
secret’ları içermez; shell commit’lerini barındıran ayrı clone runtime’da
`/sources` yoluna salt okunur bağlanır (`MORPH_REPO=/sources`). CPU/bellek/pid
sınırlarıyla çalıştırılmalıdır. Fly.io’ya deploy yapılmadı.
Güncel controller ayrıca güvenilir Docker endpoint'i, ortak staging ve ayrı
runner image'ı ister; Faz 4 kurulumunu yukarıdaki güncel nottan uygula.

## Bu oturumdaki doğrulama

- Node 24.22.2 altında 24 lint/typecheck görevi ve 6 shell testi geçti.
  EAS root/republish parser düzeltmeleri sonrası worker typecheck/lint ve 8 worker testi geçti.
- Hosted Storage/DB smoke testi 17 kontrolü geçti; geçici hesap/kayıt/blob’lar temizlendi.
- Kalıcı S0 ve queued build üzerinden gerçek iOS export geçti: 2 dosya,
  2.332.738 byte; native manifest hash’i
  `454608676eeacb577272d204a2a7c8c21564c20a0af27fe1102ec8da90f16766`.
- Docker image build geçti; düzeltme sonrası image’da ağ erişimi kapalı ve kaynak
  limitli Linux container’da 8 worker testi geçti. Önceki image’da salt okunur host
  Git clone’undan materialization geçti.
  Aynı kalıcı snapshot/build için Linux container’da gerçek install → autolinking
  → typecheck → iOS export zinciri de geçti: 2 dosya, 2.332.693 byte; native
  manifest hash’i macOS kontrolüyle aynı. EAS komutu çalıştırılmadı.
- İlk normal worker production publish, EAS/DB eşlemesi, cihazda S0/update
  doğrulaması ve kontrollü hata/fallback/panel/update kabulü **geçti**.
  Worker republish/cold restart kabulü de **geçti**: ilk açılışta hata kaldı;
  ikinci tam restart sonrasında kullanıcı S0, yeni republish kimliği ve
  Embedded=false/Acil başlangıç=false değerlerini doğruladı.
- Son denetimde altı Storage nesnesi tekrar doğrulandı; queued/running build job
  ve publishing/reconcile_required build sayıları sıfır. Son 24 lint/typecheck
  görevi Node 24.22.2 ile yeniden geçti.

Makine kaydı: [build-worker-evidence.json](build-worker-evidence.json).
Komut seçimi [Expo CLI referansı](https://docs.expo.dev/eas/cli/) ve
[autolinking dokümanı](https://docs.expo.dev/modules/autolinking/) ile, ayrıca
kurulu 27.2.0/SDK 58 CLI kaynaklarıyla kontrol edildi.
