# Morph — Expo Shell Handoff

## Kod tabanı okunabilirlik düzeni — 3 Kasım 2026 (commit/yayın yok)

Kullanıcı tüm kodlarda sıkışık yazımı, fonksiyonlar ve bloklar arasında boşluk
olmamasını düzeltmeyi istedi. apps/core/packages/scripts TS/TSX/JS/MJS/CJS
kaynakları Prettier ile düzenlendi; ortak ESLint Stylistic kuralları fonksiyon,
interface/type/export, sınıf üyeleri, çok satırlı tanımlar/ifadeler ve kontrol
blokları arasında boşluk ister. Tüm control body'lerinde süslü parantez,
1 satırda en çok 1 statement ve ayrı variable declaration uygulanır.

Prettier 3.9.10 root dev dependency; @stylistic/eslint-plugin 5.10.0 ortak
config dependency olarak sabitlendi. .prettierrc.json ve .prettierignore eklendi;
root eslint.config.mjs ile scripts de lint kapsamına alındı. `pnpm format`
Prettier → ESLint fix → Prettier uygular. `pnpm format:check` salt kontrol,
`pnpm lint:fix` auto-fix'tir. Kod satır uzunluğu100, girinti2, çift tırnak, LF.
Üretilen packages/db/src/generated-types.ts ve uygulanmış SQL migration'ları
formatlanmadı. verify-build-worker script'inde kullanılmayan ikinci build ID
binding'i kaldırıldı; enqueue çağrısı aynen çalışır.

12 lint + 12 typecheck görevi, 46 unit/shell testi ve format:check geçti.
Node24.22.2/pnpm11.6.0 korundu. Runtime/hosted kayıt/yayın/worker restart
başlatılmadı. Commit/push yok. Yeni dev tooling sebebiyle package.json ve
pnpm-lock.yaml değişti; eski S0/snapshot girdileri değiştirilmedi. Gelecekteki
shell seed/yayın için committed lock ve native manifest karşılaştırması kuralları
aynen geçerlidir. Kullanıcının açık isteği olmadan commit atma yasağı geçerli.

## Kalıcı loglama ve worker düzeltmeleri commit kapsamı — 3 Kasım 2026

Kullanıcı mevcut değişiklikleri açıkça commit etmeyi istedi. Kapsam: kalıcı
request/agent/build JSONL logları ve testleri, ardışık isteklerde publicEnv
mutasyonunun giderilmesi, graceful worker shutdown ve TypeScript 6 ile
source-level paket importlarını kapsayan agent-worker/backend-api rootDir
ayarları. Çalışma ağacındaki SDK maxBudgetUsd kaldırılması da dahildir;
maxTurns=16 ve 180 saniye oturum süresi sınırı korunur. Aşağıdaki “commit yok”
kayıtları önceki çalışma aşamalarını anlatır. Push/PR veya yeni yayın yapılmadı.
Ortak trace modülü hâlâ build-worker içindedir; @morph/logger'a taşıma bu kapsama
eklenmedi.

## Ardışık isteklerde invalid_public_env kök nedeni ve düzeltmesi — 3 Kasım 2026

Kullanıcı son başarısız işin loglarını incelemeyi istedi. Kalıcı loglar kesin
hata kodunu gösterdi: request `58b11c52-3dd4-410a-981f-2325d51361b1`, Sonnet
başarılı ve statik kontrol geçti; runner_validation `invalid_public_env` ile
kapandı. Önceki request `7ec8773a-23ce-4b3b-877a-4be1964f8179` aynı worker'da
başarılı yayınlanmıştı (build `b46dcfa4-49fe-4576-b706-f493e6a5f087`, update
`01a19e09-5884-7191-b9e0-8a74c1e11268`).

Kök neden: common.ts publicEnv doğruladığı nesneyi aynı referansla döndürüyordu.
materialize.ts runner overlay'i EXPO_PUBLIC_MORPH_TEST_CRASH alanını ekleyince
consumer.options.publicEnv kalıcı olarak üçüncü alanla kirleniyordu. Sonraki
validation aynı iki-alan allowlist'inden invalid_public_env alıyordu. Önce bir
başarılı iş, ardından sürekli başarısızlık deseni bununla açıklanıyor; önceki
loglanmamış hataların birebir nedeni ayrıca doğrulanmış sayılmıyor.

Düzeltme: publicEnv artık doğrulanmış nesnenin ayrı kopyasını döndürür; allowlist
gevşetilmedi. Frozen shared config ile üç ardışık overlay/validation regresyon
testi eklendi. 15 build + 11 agent testi, iki paketin typecheck'i ve build lint
geçti. Yeni OTA/native değişikliği gerekmez, yalnız controller worker değişir.
Commit/push/yayın yapılmadı; kullanıcının sormadan commit atma yasağı geçerli.

Hosted activeJobs=[] kontrolünden sonra PID39233 SIGTERM aldı. Kalıcı logda
worker_stop_requested ve worker_stopped doğrulandı. Yeni worker yeni kodla
başlatıldı; Node24.22.2/pnpm11.6.0/USER/subscription korunuyor; trusted shell
f3f139b. Yeni worker_ready doğrulandı: `agent-1f057f57-4c92-4cb6-93d1-67e2d84c8ed5`. Eski failed iş reset/requeue
edilmedi, yeni model/request/yayın tetiklenmedi. Kullanıcı hazır worker'a yeni
bir telefon isteği gönderebilir. API/tünel yeniden başlatılmadı.

## Kalıcı çalışma logları — 2 Kasım 2026 (commit/yayın yok)

Kullanıcı açıkça “Bana sormadan commit atma” dedi. Sonraki izleyici kaldırma
commit'i ayrıca istendi ve `e00a93a` oluşturuldu. Bundan sonraki bu loglama
çalışması çalışma ağacındadır; commit/push/OTA yapılmadı. İzleyici script'i
tekrar eklenmedi.

Başarısız istek `30c538bf-b6f5-4e6a-9ab5-a7346d1d2333`, job
`79af4aa9-1bbb-4c3a-9666-799f94c15de9`: runner_validation'dan bir saniye sonra
`agent_pipeline_failed` oldu, child/build oluşmadı. Base snapshot
`08255b59-4651-4723-8517-8d8fbd051165`, base published build
`c558ee3e-6c35-4f5c-bf96-a827fd040ca0`. Geçici generated kaynaklar temizlenmiş,
alt hata önceki worker tarafından atılmış; kesin geçmiş neden çıkarılamıyor.
Mevcut Docker/image, aynı base package/lock, shell materialization, public env
ve geçici volume preflight'ı geçti. Geçmiş hata için uydurma neden veya log yok.

Kullanıcı tam çalışma/agent loglarının saklanmasını istedi. Yeni server-only
`apps/build-worker/src/trace.ts`: request/job/build/worker correlation,
runId/pid/sequence, ISO zaman, nested span süreleri, fsync'li append-only JSONL.
`.morph/logs/<request-id>.jsonl`; request'siz build için
`.morph/logs/build-<build-id>.jsonl`, başlangıç/worker için `worker.jsonl`.
Dosyalar 0600; yeni log klasörü 0700. Symlink/hardlink hedefleri reddedilir;
log yazım hatası sessizce atılmaz. .morph Git dışındadır; runner/agent log
dizinine erişmez. Yeni bağımlılık/native/runtime/dependency-lock değişikliği yok.

Agent deneme/model/SDK mesaj türü ve sonuç metrikleri, token/turn/cost,
tool allow/deny, tool başlangıç/sonuç/süre, güvenli dosya yolu/byte/hash,
statik kontrol/onarma, runner image/install/export, command çıkış/sinyal/süre,
stderr byte sayısı ve TS/PNPM tanı kodları, snapshot, publication ve terminal
hata zinciri kaydedilir. Prompt/source/provider metni, tool argümanları/çıktıları,
credential/env ve gizli düşünce saklanmaz. Sabit hata kodları allowlist ile
korunur; tanınmayan harici hatalar unclassified_error olur. Telefonun mevcut
kısa request_events akışı korunur; yeni kayıtlar yerel operator loglarıdır.

11 agent + 14 build unit testi, iki paketin typecheck/lint ve script syntax
kontrolü geçti. Gerçek başarısız subprocess ile exit/TS kodu kaydı ve ham
stderr redaction, cause zinciri, dosya kalıcılığı/izinleri ve unsafe hedef test
edildi. SDK deny hook'u ve operational validation failure trace'i de doğrulandı.

Aktif/queued job olmadığı hosted query ile doğrulandı; eski idle worker PID
11094 durduruldu. Yeni worker yeni log koduyla başladı:
`agent-f0a2238c-bb9b-4b04-933e-7a629d3284a6` (USER/subscription korunur,
Node24.22.2/pnpm11.6.0; trusted head shell f3f139b). Gerçek worker_ready ve
fsync'li worker.jsonl başlangıç/command logları doğrulandı. API/tünel
başlatılmadı/durdurulmadı. Yeni request/model/yayın veya eski failed job retry
yapılmadı. Sonraki telefon isteği yeni kalıcı loglara yazılacak. Ctrl+C/SIGTERM
artık devam eden worker cycle'ı bitirdikten sonra poll'u kapatır.

## Request restore düzeltmesi production iOS OTA yayınlandı — 2 Kasım 2026

Kullanıcı `f3f139b` düzeltmesini mevcut Merhaba Fatih kaynakları korunarak
production iOS OTA yayınlamayı açıkça onayladı. Kaynak commit `f3f139b07ac533146c8cb42a23845f8695fd446c`.
EAS head → başarılı published build → kaynak snapshot eşlemesi doğrulandı;
son DB satırı aktif kabul edilmedi. Yeni immutable root seed ayrı oluşturuldu;
eski snapshot/S0/build girdileri değiştirilmedi.

- Yeni snapshot: `0a664c4d-a5ba-4ff2-9e88-052c76a105eb`.
- Kaynak snapshot: `f980bd63-5d0c-43c1-ada4-09c7ac17e09e`.
- Build: `1f7e6974-28fa-404c-8435-c98eb1afb321`.
- EAS group: `e37950ca-715c-4a42-a972-4e690308644c`.
- iOS update: `01a19d6f-396c-7e0d-95e9-918a1ad32bd6`.
- Runtime: `morph-sdk58-v2`; production channel/branch.

İzole locked install → ağ kapalı typecheck/iOS export → temiz publisher → EAS
zinciri geçti. Hosted readback build/job succeeded ve published mapping'i,
bütün Merhaba Fatih kaynak/lock byte'larının korunduğunu, yeni manifest hash'ini
ve önceki native manifest ile eşleşmeyi doğruladı.
Kanıt: `docs/mobile-request-restore-evidence.json`. Yerel 10 shell testi,
shell/core typecheck ve lint geçti. Adapter ve native dependency değişikliği yok.

Yeni shell tamamlanan terminal request durumunu/loglarını owner-scoped cache'e
yazar, yeniden açılışta offline geri yükler. Eski cache'de yalnız requestId varsa
başarı uydurmaz; backend yokken “Bağlantı bekleniyor…” gösterir ve aynı request'i
GET ile doğrulamaya devam eder. Backend URL pending request'te düzenlenebilir;
belirsiz request kilidi ve server enqueue guard korunur. Yeni URL'yi girdikten
sonra başarılı terminal GET alınmalı; sonraki cold restart yerel terminal cache'i
yükler. Auth/owner değişiminde panel state ayrıdır.

Telefon için güncel backend:
`https://press-paid-went-soundtrack.trycloudflare.com` (son HTTPS kontrol 401).
API/worker/tünel açık bırakıldı; USER ve subscription auth korundu.
Servislerin EAS head okuması eski trusted shell `4ef132d` üzerinden devam ediyor;
yeni başlangıç komutları aşağıdaki dokümanda yeni shell'e pinli.
Telefonda Güncellemeyi kontrol et → yeniden başlat ve uygula; sonra yeni backend
URL'sini gir. Alternatif iki cold restart ile otomatik OTA alımı kullanılabilir.
Bu yeni OTA'nın fiziksel cihaz kabulü henüz yapılmadı. CUA simülatör gözlemi
cgWindowNotFound verdi; cihazda çalıştığı iddia edilmedi. Push/PR/Fly.io yok.

Aşağıdaki kayıtlar önceki durumun tarihçesidir; yayın onayı ve 403 engeli çözüldü.

## Supabase erişimi düzeldi; mobil recovery OTA onayı bekliyor — 2 Kasım 2026

Kullanıcı CLI'ye yeniden login oldu. Son kontrol sunucu credential'ını başarıyla
yükledi; `299e4822-2fd9-4e40-b3a8-8f74eb70817b` request'i succeeded, child
`f980bd63-5d0c-43c1-ada4-09c7ac17e09e`, build
`2e29284e-3bc1-487a-b2b1-d2ddec183569` succeeded/published doğrulandı.
Group `c298ccd8-1a10-4405-89eb-1e9e322104e9`, iOS update
`01a19957-7313-7f17-98b5-c1def85a00ad` (ekran görüntüsüyle aynı),
runtime `morph-sdk58-v2`. Kullanıcı Kapat ile Merhaba Fatih ekranının göründüğünü
onayladı. Telefon kaynaklı request → gerçek OTA → ekran etkileşimi geçti;
backend kapalıyken panelin eski request durumunda takılması ayrı açık sorundur.

API/worker `4ef132d75edc2079ba09759bf0084cb5aed787bd` trusted head shell ile
tekrar başlatıldı, backend_listening ve worker_ready alındı. Subscription auth,
USER, Node 24.22.2, pnpm 11.6.0 korundu. Yeni geçici HTTPS adresi:
`https://press-paid-went-soundtrack.trycloudflare.com`.
Eski `encoding-age-retrieve-disposal` adresi artık çalışmıyor. Mevcut telefondaki
shell pending request sırasında URL'yi kilitler; çıkış/giriş de owner cache'ini
sildiği için varsayılmamalı, aynı eski kayıt geri yüklenir.

`f3f139b` offline/restore düzeltmesi hazır ve 10 test/typecheck/lint geçti.
Kullanıcıya bu commit'i mevcut Merhaba Fatih kaynaklarını koruyarak production
iOS OTA yayınlama onayı async soruldu; henüz yanıt yok. Açık onay gelmeden yayın
başlatma. Onaydan sonra EAS head'i yukarıdaki group ile karşılaştırıp kaynakları
published build/snapshot'tan pinle. Tekrar kullanılabilir operator script'i artık
optional üçüncü evidence dosya adını kabul eder; eski kanıtı overwrite etmez.
Örnek: `node scripts/upgrade-mobile-shell.mjs f3f139b c298ccd8-1a10-4405-89eb-1e9e322104e9 mobile-request-restore-evidence.json`.
Bu komut henüz çalıştırılmadı; yeni hosted seed/build/yayın yok. API/worker/tünel
telefon testi için açık. Push/PR ve Fly.io deployment yapılmadı.

## Yeniden açılışta request durumunun takılması — 2 Kasım 2026

Kullanıcı “güncelle çalıştı” dedi; yeniden açınca Morph panelinde request
`299e4822-2fd9-4e40-b3a8-8f74eb70817b`, boş loglar, “Çalışıyor…” ve
“Bağlantı kesildi” görüyor. Ekran görüntüsündeki çalışan update
`01a19957-7313-7f17-98b5-c1def85a00ad`; bu kimlik gözlemdir, hosted build/snapshot
mapping'i henüz okunamadı. Kaynak snapshot'ı bu kimlikten published build ile çöz;
son DB satırını aktif kabul etme. Kullanıcıya paneli Kapatınca Merhaba Fatih
uygulamasının görünüp görünmediği soruldu; yanıt henüz bekleniyor.

Yerel kontrol: API port 3000 kapalı ve son Quick Tunnel adresi çözülemiyor.
Genel Expo/Supabase internet erişimi var. Backend admin key'i yükleyen Supabase
CLI iki denemede başarısız; güvenli stderr teşhisi gerçek HTTP 403 döndürdü:
“Your account does not have the necessary privileges to access this endpoint.”
Anahtarlar loglanmadı. Hosted request/build sonucu okunamadı; servis restart,
yeni tünel ve yeni OTA yayını yapılmadı. Doğru proje erişimi olan CLI hesabına
dönülmeden backend restart veya yayın yapılamıyor; izinler otomatik genişletilmez.

Yerel düzeltme: RequestPanel terminal durum/loglarını owner-scoped cache'e yazar,
OTA/cold restart sonrası ağ yokken terminal sonucu geri yükler. Eski cache'de
sadece requestId varsa durum bilinmiyor sayılır, bağlantı yokken “Çalışıyor…”
göstermez. Backend URL pending request sırasında düzenlenebilir; aynı request
GET ile yeniden doğrulanır. Submit belirsiz durumda kapalı kalır; yeni POST,
kilit kaldırma veya kör job retry yok. 10 shell testi geçti; tamamlanan gerçek
fixture isteğini unmount/remount + offline restore ve legacy request URL düzeltme
ile GET-only recovery doğrulandı. Shell/core typecheck ve lint kontrol edildi.
Düzeltme henüz EAS'e yayınlanmadı; önce CLI erişimi, sonra yeni aktif EAS/build
mapping'i doğrulanmalı ve yeni shell düzeltmesinin yayını için açık onay alınmalı.

## Telefon gönderim hatası: yerel servisler yeniden açıldı — 2 Kasım 2026

Panel fix OTA cihazda çalışıyor (`01a19949-36a3-7bd4-9d8a-382a1318a32a`),
fakat kullanıcı Gönder sonrası genel hata gördü. Kontrolde API port 3000 kapalı,
eski Quick Tunnel HTTP 530 idi; sahibin yeni request kaydı ve açık job'ı yoktu.
API/worker yeni trusted shell `4ef132d75edc2079ba09759bf0084cb5aed787bd` ile
başlatıldı; backend_listening ve worker_ready alındı. Node `24.22.2`, pnpm
`11.6.0`, subscription auth ve `USER` korundu, server publish opt-in açık.
İlk tünel açma isteği otomatik onay incelemesince özel ağ erişim onayı eksikliğiyle
reddedildi. Kullanıcı 127.0.0.1:3000'daki Bearer doğrulamalı istek/owner-log API'sini
geçici Cloudflare HTTPS üzerinden açmayı açıkça onayladı; tünel sonra açıldı.

**Yeni telefon backend adresi:**
`https://encoding-age-retrieve-disposal.trycloudflare.com`.
Eski `able-hand-dictionary-symphony` adresini telefon panelinde değiştir.
API ve yeni HTTPS adresi beklenen unauthenticated 401 ile doğrulanır. Geçici
servisler Mac/Docker açıkken çalışır; Fly.io deployment yok. Yeni telefon
isteği ve sonraki OTA kabulü henüz tamamlanmadı. API/worker/tünel açık bırakıldı.

## Mobil panel dokunma düzeltmesi — 2 Kasım 2026

Kullanıcı güncel OTA'da Morph panelindeki Gönder, Çıkış yap ve Kapat düğmelerinin
hiç tepki vermediğini bildirdi. Mevcut `01a1991c-8c37-7500-87e5-61983f8432e4`
iOS update'i simülatörde incelendi; Kapat koordinat dokunması paneli kapatmadı.
API/HTTPS 401 ile erişilebilir; test sahibine ait yeni request kaydı yoktu.
Sorun için native Modal kaldırıldı; panel uygulamanın aynı responder kökünde
absolute View olarak açılıyor. İlk açılıştan sonra mounted kalır; kapanıp açılınca
draft/polling korunur. Kapalı panel accessibility ağacından saklanır; Android
geri düğmesi kapatır. Kaynak commit: `4ef132d`, branch `feat/expo-shell`.
Node `24.22.2`, pnpm `11.6.0`; 9 shell testi, shell/core typecheck ve lint geçti.

Ayrı `com.morph.touchverification` simülatör fixture'ında mevcut native binary
ve düzeltilmiş bundle kullanıldı; OTA yalnız bu ayrı test kopyasında kapalıdır.
Production uygulama değiştirilmedi. Offline fixture auth kullanır; Kapat,
yeniden aç ve Çıkış yap gerçek CUA dokunmalarıyla geçti. Gönder de handler'a
ulaşıp embedded/release guard mesajını gösterdi; bu fixture HTTP/model/yayın
kabulü değildir. Kanıt: `docs/mobile-panel-touch-local-evidence.json`.

`upgrade-mobile-shell.mjs <commit> <expected-group>` hazırdır: EAS production
head'i explicit group ile karşılaştırır, başarılı published build üzerinden
snapshot'ı çözer; mevcut sayaç kaynaklarını byte-identical tutup yeni shell'e
ayrı immutable root seed oluşturur. Shell commit değiştiği için eski snapshot'a
child yazmaz. Eski S0/snapshot/build girdileri değişmez. Dependency lock/package
ve native manifest eşleşmesi olmadan yayın yok; mevcut izole worker/publisher
zinciri kullanılır. Belirsizlikte kör yeniden çalıştırma yapılmaz; evidence
kimliklerinden readback/reconciliation gerekir.

**Yayın tamamlandı.** Kullanıcının “Evet yayinla” açık onayından sonra
production head tekrar doğrulandı; yeni root seed mevcut published snapshot'ın
sayaç kaynaklarını ve lock byte'larını aynen korur. Kaynak commit `4ef132d75edc2079ba09759bf0084cb5aed787bd`.

- Yeni snapshot: `1f4cb96d-7eb6-4411-95b4-5488bbcdaf01`.
- Kaynak snapshot: `953c37b9-b4e6-4197-89c5-3481ec90d553`.
- Build: `463c35fb-9346-45ed-aee4-543ea48375f7`.
- Group: `00e9b374-ed94-468a-98cf-c2fb78574db1`.
- iOS update: `01a19949-36a3-7bd4-9d8a-382a1318a32a`.
- Runtime: `morph-sdk58-v2`; channel/branch `production`.

İlk controller oturum kesintisinde export sırasında durdu. Eski controller/publisher
süreçlerinin bittiği ve DB `publication_state=none` olduğu kontrol edildi. Yeni
job/requeue/lease takeover yapılmadan aynı job ve worker kimliğiyle operatör
kontrolünde prepublication build tekrar export edildi ve yayın tamamlandı.
Belirsiz EAS sonucu yok. Hosted readback build/job succeeded, published update
mapping, bütün kaynak/lock byte'ları, manifest hash'i ve önceki binary ile native
manifest eşleşmesini doğruladı. Kanıt: `docs/mobile-panel-touch-evidence.json`.

**Düğmesiz gerçek OTA alımı simülatörde geçti:** Kurulu native binary'de
`EXUpdatesCheckOnLaunch=ALWAYS`, launch wait `0` okundu. Update düğmesine basmadan
iki cold restart yapıldı; Morph paneli yeni update ID'yi, Embedded=false ve
emergency=false gösterdi. Yayınlanan gerçek OTA'da Kapat dokunması paneli kapattı;
sayaç ekranı korunuyor. Fiziksel telefon kabulü ve telefondan yeni istek/OTA
kabulü hâlâ kullanıcıyla yapılacak. Sonraki isteğin base'ini yeni EAS group →
published build → snapshot eşlemesinden çöz; son DB satırını aktif kabul etme.
Yerel API/consumer/tünel yeniden başlatılmadı; `USER` ve subscription auth korundu.
Push/PR/Fly.io deployment yapılmadı. İlk otomatik yayın onayı reddi açık kullanıcı
onayıyla çözüldü.

Aşağıdaki bölüm önceki başarılı backend/EAS kabulünün kaydıdır.

## Mobil canlı log ve EAS uçtan uca kabulü — 2 Kasım 2026

Kullanıcı EAS yayınını, istek sonrası canlı agent loglarını ve değişikliklerin
commitlenmesini açıkça istedi. Kaynak commit'i `278e5117811c6b8b78e356f4f94aaf4f5f2a8ef7`
(`278e511`), branch `feat/expo-shell`. Node `24.22.2`, pnpm `11.6.0`.
Önceki hosted backend/immutable snapshot değişiklikleri de bu commit'e dahildir.
Bu bölümün bulunduğu son kabul commit'i kanıtları/devir notlarını sürümler.
Push/PR/merge ve Fly.io deployment yapılmadı.

**Gerçek kabul geçti:** Yeni committed mobil shell seed'i EAS'e yayınlandı.
Ardından gerçek HTTPS authenticated `POST /requests` isteği, cihazın update ID'si
ile EAS/DB eşlemesinden sabitlendi. Yerel Claude Pro/SDK Sonnet sayaç isteğini
üretti; tool/model/validation olayları işlem sürerken HTTPS event endpoint'inden
alındı. İzole validation/export → kalıcı child → atomik build handoff → izole
build/export → temiz publisher → production iOS EAS Update zinciri tamamlandı.
Request ve hem agent hem build job `succeeded`. Yayın belirsizliğinde request
`reconcile_required` olarak kilidi tutar; publish/reconcile bitmeden sonraki
istek/rollback enqueue edilemez. Validation-only mod korunur.

- Bootstrap seed: `26dd02de-dfcd-41c2-8ad1-52636c61e8f2`; build `ab3c0b7e-8494-4a61-8e23-e6d7a3388dea`.
- Bootstrap group: `dcadeb15-ce79-4556-b203-1683cf668204`.
- Request: `bd63804d-32f7-497e-9f63-765ca13947cb`; agent job `91c12d70-0a04-46a8-869f-38fa81bd1c11`.
- Son kalıcı child: `953c37b9-b4e6-4197-89c5-3481ec90d553`; parent `26dd02de-dfcd-41c2-8ad1-52636c61e8f2`.
- Son build: `51fc41d8-6951-4497-ac00-7565a821ea98`.
- Sunulan EAS group: `225689ac-03b5-4b15-8c57-44eb0dc7713a`.
- Sunulan iOS update: `01a1991c-8c37-7500-87e5-61983f8432e4`.
- Runtime: `morph-sdk58-v2`; branch/channel `production`.
- Yeni shell lock SHA-256: `f7ce5b4d64e180983436bcab3556f2fd7aaca71ee9e0407ab3b0b42a204f5223`.
- Hosted manifest SHA-256: `50a6c4d31bc95299244907e3df27c39918256f4d542d7e01cec4b278923206f7`.
- Yerel readSnapshot manifest SHA-256: `ad2a6fedefe8da8d05a088e43d155ab2dd9c9b6e3b0142bba69ed9797850676a`.

Eski S0 `16c06b91-b746-42b2-9643-860699429b83`, shell `1110a4b` ve eski
`328bb540…76e50c` lock girdileri değiştirilmedi. Yeni shell snapshot'ı ayrı
committed girdilerdir. Native manifest hash'i eski v2 binary ile aynı kaldı;
worker eşleşme olmadan publish başlatmaz. Adapter uygulaması yoktur; feature
React local state kullanır. `.d.ts` runtime yeteneği sağlamaz.

Yeni migration `20261102010000_request_publish_events.sql` hosted projeye
uygulandı; gerçek DB tipleri yeniden üretildi. `request_events` owner-read ve
service-only append kullanır. Loglar sabit model/tool/aşama kodlarıdır; prompt,
kaynak byte'ı, provider metni, credential ve gizli düşünce loglanmaz. Panel 1 sn
cursor polling yapar, sınırlı log penceresi otomatik aşağı kayar. Son request ve
HTTPS adresi owner başına saklanır. Çıkış/owner değişiminde loglar temizlenir.
Server publish opt-in: `MORPH_ALLOW_PUBLISH=1`; request ayrıca `publish:true` ister.
Token yalnız Authorization header'ındadır. API girişinde gerçek `Updates.updateId`
published group eşlemesiyle çözülür; stale cihaz önce güncelleme yapmalıdır.

Kanıtlar: [mobile-shell-bootstrap-evidence.json](docs/mobile-shell-bootstrap-evidence.json),
[mobile-publish-evidence.json](docs/mobile-publish-evidence.json).
Son readback bütün kaynak/lock/manifest hash'lerini, parent'ı, yayın eşlemesini ve
iki succeeded job'ı doğruladı. Create-only duplicate upload gerçek Storage'da
409 aldı; byte'lar değişmedi. 24 lint/typecheck görevi, 32 unit, 8 shell ve gerçek
PostgreSQL handoff/reconciliation testi geçti. Geçici owner test session'ı
finally'de yalnız local scope ile kapatıldı; telefon oturumuna global logout yok.

## Telefon testi ve yerel servisler

Backend HTTPS: `https://able-hand-dictionary-symphony.trycloudflare.com`.
API, consumer ve Cloudflare test tüneli bu oturum sonunda açık bırakıldı. Mac,
Docker ve süreçler açık kalmalıdır; bu bir Fly.io/kalıcı deployment değildir.
Yeni oturumda erişimi doğrula; tünel yeniden başlarsa URL değişebilir. Operator
komutları/sınırlar: [MOBILE-LIVE-REQUESTS.md](docs/MOBILE-LIVE-REQUESTS.md).

Telefonda Morph panelinden güncellemeyi indirip yeniden başlat. Son update ID'sini
yukarıdaki kimlikle karşılaştır. Kendi test hesabınla giriş yap, HTTPS adresini
alana yapıştır ve isteği gönder. İstek kimliği görünene kadar paneli açık tut;
model/tool/validation/yayın loglarını izle. Tamamlanınca yeni OTA'yı indir ve
uygula. **Gerçek telefonda cold restart, sayaç etkileşimi ve telefon kaynaklı
istek kabulü henüz kullanıcı tarafından doğrulanmadı.** Sonraki adım bu kullanıcı
kabulüdür; backend/EAS kabulü gerçek HTTP istemcisiyle otomatik yapıldı.

Sonraki isteğin base'i son DB satırından değil EAS head → published build →
snapshot eşlemesinden alınmalı. Yerel `.morph/` Git dışındadır; bu kabulün child
kaynakları artık hosted Storage/DB'de de vardır. Hard-kill/ambiguous publication
sonrası otomatik lease takeover/requeue yoktur; operatör uzlaştırması gerekir.
Yerel subscription auth için `USER` korunmalıdır. Yeni dependency/native yetenek
ve ikinci kullanıcı dağıtımı bu işin kapsamına eklenmedi.

Aşağıdaki bölümler önceki durum kayıtlarıdır.

## Hosted backend → agent → kalıcı child kabulü geçti — 2 Kasım 2026

Kullanıcı hosted migration ve yayınsız DB/private Storage kabul yazımlarını açıkça
onayladı; önceki otomatik inceleme engeli çözüldü. `20261101120000_agent_intake.sql`
bağlı Supabase projesine uygulandı ve DB tipleri gerçek hosted şemadan yeniden
üretildi. Branch `feat/expo-shell`; HEAD `5be0383`; değişiklikler çalışma ağacında,
commit/push/PR yok. Node `24.22.2`, pnpm `11.6.0`.

**Gerçek kabul tamamlandı:** S0 sahibine ait geçici authenticated test session'ıyla
backend handler'a “S0 ekranına sayaç ekle” isteği gönderildi. EAS production head'i
published build üzerinden S0'a sabitlendi. Gerçek yerel Claude Pro/SDK Sonnet ilk
denemede local-state sayaç üretti. Scoped araçlar, statik validation, ağ kapalı
`validateInRunner` typecheck/iOS export, local seal/readSnapshot, create-only
private Storage upload/readback ve DB child kaydı geçti. Request polling ve job
`succeeded`. Test session'ı e-posta/parola değişikliği olmadan açıldı ve script'in
finally'sinde yalnız bu session `local` scope ile kapatıldı; global logout yok.

- Request: `e1fe225f-75b0-40bf-8e6a-46920b48131f`.
- Agent job: `304a824c-e01c-4b20-8add-932762607242`.
- Kalıcı child: `b204eba3-9dd9-4cec-888d-885c153e665f`.
- Parent: `16c06b91-b746-42b2-9643-860699429b83`.
- Hosted manifest hash: `6fdf291908c180401f7ab64c82a6beba942984d29ebdb1fc03aa959b23b8fd06`.
- Yerel artifact readSnapshot hash: `3657643fbbbdaaa99df94a4f1f2992615f45718d6db4a1145b8964dedeb6d2c3`.

S0'ın shell commit/runtime/lock girdileri ve blob'ları korunuyor. Adapter yok;
sayaç React local state kullanıyor. Yeni child aktif sürüm sayılmıyor. Son
hosted readback parent, manifest, bütün kaynak/lock hash'leri ve terminal request/job
bağlantısını tekrar doğruladı. Var olan manifest'e `upsert:false` yüklemesi gerçek
Storage'da 409 aldı ve byte'lar değişmedi. Child için build sayısı sıfır.

Export 2 artifact / 2.333.974 byte; native manifest hash'i S0 ile aynı. Gerçek
hosted tiplerle 24 lint/typecheck görevi ve 30 unit testi tekrar geçti; önceki
6 shell ve gerçek yerel PostgreSQL concurrency/queue testi korunuyor.
Kanıt: [agent-backend-evidence.json](docs/agent-backend-evidence.json).
Komutlar/sınırlar: [AGENT-BACKEND.md](docs/AGENT-BACKEND.md).

**Telefondan agent akışı henüz test edilemez:** `RequestOverlay` gönderme düğmesi
hâlâ devre dışı ve API'ye bağlı değil. Backend servisleri public deploy edilmedi;
otomatik build/publish zinciri eklenmedi ve bu child EAS'e yayınlanmadı. Mevcut
çalışan EAS group'u `d17fa62c-aaa6-4b71-ad7c-05286052fd95` değişmedi. Sonraki
kapsam mobil authenticated intake/polling bağlantısı ve yayın zincirinin açık
request kilidini publication/reconciliation sonuna kadar korumasıdır. Yeni
immutable shell/lock eşleşmesi sabitlenmeden eski S0 girdileri değiştirilmemeli.
EAS yayını ve Fly.io deployment bu işin dışında kaldı.

Aşağıdaki bölümler önceki durum kayıtlarıdır; hosted onay engeli artık yoktur.

## Backend intake ve child snapshot kalıcılığı — 1 Kasım 2026

Branch `feat/expo-shell`, başlangıç HEAD `5be0383`. Node `24.22.2`, pnpm
`11.6.0`. Değişiklikler çalışma ağacında; commit/push/PR yapılmadı.

Backend `POST /requests` ve owner-scoped `GET /requests/:id`, agent job
consumer, EAS head → published build → parent pinning, kullanıcı/tek channel
zinciri boyunca backpressure ve genel create-only child saklama kodu eklendi.
Runner/controller/publisher izolasyonu ve eski S0 shell/runtime/lock girdileri
korundu; adapter eklenmedi. Consumer `validateInRunner` sonrası child saklar,
build/publish job üretmez. Aynı içerik farklı parent/request geçmişi taşıyabilir.

Yeni migration `20261101120000_agent_intake.sql`: request tablosu/RLS/RPC'ler,
manifest hash'i, parent guard ve ortak enqueue kilidi. Upload/readback tamamlanmadan
DB child yazılmaz. Kısmi prefix orphan kalır; exact retry çatışan byte'ı overwrite
etmez. Belirsiz DB insert aynı ID/hash readback ile kurtarılır. Belirsiz terminal
job cevabı otomatik requeue edilmez ve operatör uzlaştırmasını bekler.

**Hosted kabul bekliyor:** Otomatik onay incelemesi bağlı Supabase migration'ını
ayrı açık kullanıcı onayı eksikliği gerekçesiyle reddetti; güncel kapsam ve yerel
test kanıtıyla aynı eylemin ikinci incelemesi de reddedildi. Migration uygulanmadı;
hosted request/job/child/Storage yazılmadı. DB tipleri pending migration'a elle
senkronize edildi; onaydan sonra yeniden üretilmeli. EAS/Fly.io kapsam dışında.

Yerel doğrulama: 24 lint/typecheck görevi, 30 unit, 6 shell ve ayrı gerçek
PostgreSQL 17 migration/queue/concurrency testi geçti. Backend handler → consumer
→ scoped edit replay → statik validation → gerçek ağ kapalı typecheck/iOS export
→ seal → create-only upload/readback kodu geçti. Auth/DB/Storage/EAS bu son testte
explicit fixture; yeni Anthropic çağrısı yok. Export 2 artifact / 2.333.576 byte;
native manifest hash'i S0 ile aynı. Bu sonuç hosted kabul veya OTA kanıtı değildir.

Yerel child: `41b8fa40-d669-4ae9-808c-a88c71173f7d`, parent kalıcı S0
`16c06b91-b746-42b2-9643-860699429b83`. Artifact `.morph/snapshots/<id>/` altında,
Git dışında. **Yerel readSnapshot manifest hash'i**
`b7b319bc3588ebb02def3f196c2db7ba53259ef82b3b49655c85db53fccd2a4e`.
Storage fixture'ında kompakt serileştirilen manifest'in hash'i ayrıdır; kanıttaki
`manifestHash` yerel artifact için kullanılmamalı, `localManifestHash` kullanılmalı.
Başlangıçtaki sayaç artifact'ı da beklenen hash ile readSnapshot üzerinden doğrulandı.

Detay/komutlar: [AGENT-BACKEND.md](docs/AGENT-BACKEND.md).
Yerel kanıt: [agent-backend-local-evidence.json](docs/agent-backend-local-evidence.json).
Hosted kabul script'i `scripts/accept-agent-backend.mjs` hazır fakat çalıştırılmadı;
S0 sahibine ait access token'ı yalnız env'de ister. Açık hosted onayından sonra
migration → generated types → gerçek authenticated intake/SDK/runner → kalıcı
child/readback/polling kabulü yapılmalı. EAS yayını ve deployment yapılmamalı.

Aşağıdaki bölümler önceki kabul kayıtlarıdır.

## Faz 4 — yayınsız agent snapshot kabulü — 1 Kasım 2026

Branch `feat/expo-shell`; başlangıç `d426a55` ve commitlenmemiş runner
izolasyonu değişiklikleri korundu. Çalışma sırasında HEAD dışarıdan `15ff154`
(`feat: isolate build runner credentials and filesystem`) commit'ine ilerledi.
Bu çalışma kullanıcının isteğiyle commitlendi. Push/PR, hosted yazma,
EAS yayını veya deployment yapılmadı.
Node `24.22.2`, pnpm `11.6.0`, Claude Agent SDK `0.3.316` kullanıldı.

Shell-api salt okunur `.d.ts` olarak `FeatureProps` ve storage/http/telemetry
sözleşmelerini içeriyor. Agent workspace'inde yalnızca `user-app/` ve bu tip
yüzeyi var; shell kaynakları yok. Scoped MCP araçları yalnızca `user-app/src/`
kaynaklarına yazabilir. Traversal/symlink/hardlink, dosya/byte sınırları ve
korunan config byte'ları denetlenir. SDK built-in araçları ve settings kapalı;
kesin tool allowlist'i PreToolUse hook'uyla da uygulanır. Auth env'i filtrelenir;
macOS CLI keychain erişiminin gerektirdiği `USER` korunur. En fazla üç oturum
Sonnet → Sonnet → Opus; statik/compiler başarısızlığı sınırlı geri bildirimle
onarılır. Auth/transport/altyapı hatalarında kör retry yoktur.

**İlk kabul geçti:** Kullanıcı S0 user-app kaynaklarının/tip sözleşmesinin
Anthropic'e gönderilmesini açıkça onayladı. Gerçek SDK Sonnet ile ilk denemede
“S0 ekranına sayaç ekle” isteğini üretti; scoped tool'lar, statik validation,
izole typecheck ve ağ kapalı gerçek iOS export'u geçti. Yerel, tam ve create-only
snapshot `49d4cb53-3430-4406-b766-12882d1124fa`; parent kalıcı S0
`16c06b91-b746-42b2-9643-860699429b83` DB/private Storage'dan salt okunur
indirilip hash'leri doğrulandı. Çıktı `.morph/snapshots/49d4cb53-3430-4406-b766-12882d1124fa/`
altında kaynak ağacı, lockfile, manifest ve validation kaydıdır. `.morph/` Git
dışındadır; bu artifact temiz bir clone ile gelmez. Son readback
manifest/kaynak/lock hash'lerini tekrar doğruladı.

S0'ın shell commit'i `1110a4b59566544c10d3166e9caa54b242b94f8c`, runtime'ı
`morph-sdk58-v2` ve lock hash'i `328bb540…76e50c` korundu. Yeni root lockfile SDK
bağımlılıklarını içerir; eski S0 build girdileri hâlâ eski committed blob'lardır.
Eski shell adapter/props sağlamaz; sayaç React local state kullanır ve shell-api
import'u bu parent için reddedilir. v1 tipleri eski S0'a çalışma zamanı yeteneği
eklemez; adapter kullanımı yeni committed shell/lockfile eşleşmesi gerektirir.

Doğrulama: 24 lint/typecheck görevi, 6 shell testi, 6 agent + 5 validation +
11 worker unit testi, 2 Docker izolasyon testi ve 1 gerçek Docker compiler hata
testi geçti. Sayaç export'u 2 artifact / 2.333.574 byte; native manifest hash'i
Faz 3/S0 ile aynı. Runner image `05b202078741…`; validation-only yolunda
publisher kurulumu/EAS çağrısı yok. Compiler tanıları hata mesajı/log yerine
ayrı, boyutu sınırlı untrusted veri alanından onarıma gider.

Kayıt: [docs/AGENT-WORKER.md](docs/AGENT-WORKER.md),
[docs/agent-snapshot-evidence.json](docs/agent-snapshot-evidence.json).
Yerel snapshot henüz hosted snapshot/build/job kaydı değildir; OTA/cihaz kabulü
sayılmaz. Sonraki kapsam backend intake → agent → build zinciri ve hosted
snapshot saklama bağlantısıdır. Adapter'ları açmadan önce yeni shell sürümü
sabitlenmelidir. Fly.io deployment bu işin dışında kaldı. Aşağıdaki bölümler
önceki kabul kayıtlarıdır.

## Faz 4 hazırlığı — yerel runner izolasyonu — 1 Kasım 2026

Branch `feat/expo-shell`, başlangıç `d426a55`; başlangıç ağacı temizdi.
Node `24.22.2` ve pnpm `11.6.0` kullanıldı. Faz 3 cihaz kabulü aşağıdaki
kayıtta korunur. İlk Faz 4 hazırlığı olarak build controller/publisher ile
snapshot kodunun çalıştığı runner ayrıldı.

Runner'a server key, EAS token, host HOME/CLI oturumları, repo veya Docker
socket'i verilmez. Kilitli dependency kurulumu yalnızca committed seed ile
ağ açıkken yapılır; snapshot daha sonra ağ kapalı ayrı container'a girer.
UID 1000, read-only root, salt okunur input'lar, capability kapatma ve kaynak
sınırları uygulanır. Runner'ın config/node_modules/kaynak ağacı publisher'a
taşınmaz. Sadece byte olarak doğrulanan bundle/asset'ler ve yeniden oluşturulan
metadata temiz committed publisher'a geçer. EAS metadata path traversal yolu
da reddedilir. Docker/image yoksa hostta çalıştırma fallback'i yoktur.
Republish/reconcile temiz publisher kullanır; yeni yayın planına runner image
ID'si yazılır. Eski publication/reconciliation sözleşmesi korunur.

Doğrulama: 24 lint/typecheck görevi, 6 shell testi, 11 worker unit testi,
2 gerçek Docker izolasyon testi ve ağ kapalı gerçek S0 iOS export'u geçti.
Export iki dosya/2.332.661 byte; native manifest hash'i Faz 3 ile aynı.
Runner/controller image build'leri ve güncel controller image'ında ağ kapalı
11 worker unit testi geçti. Supabase/EAS'e işlem yapılmadı;
yeni snapshot/build/job/yayın yok. Runner izolasyonu, dokümantasyon ve kanıtlar
kullanıcının isteğiyle birlikte commitlendi; push/PR yapılmadı.

Komutlar, güven sınırı ve sınırlamalar:
[docs/RUNNER-ISOLATION.md](docs/RUNNER-ISOLATION.md).
Kanıt: [docs/runner-isolation-evidence.json](docs/runner-isolation-evidence.json).
Staging yerelde ignore edilen `.runner-tmp/` altındadır; Docker host yolu
görmelidir. `MORPH_RUNNER_TMP` ve `MORPH_RUNNER_IMAGE` operatör ayarlarıdır.
Yerel Node controller → Linux Docker runner doğrulandı; container controller'ın
harici daemon topolojisi ve Fly.io deploy'u henüz doğrulanmadı. Disk kotası ve
controller hard-kill sonrası sahipsiz Docker kaynak temizliği deployment işidir.

**Sonraki iş:** shell-api `.d.ts` sözleşmesi; ardından shell kaynaklarını
görmeyen, yalnızca `user-app/` altında çalışan scoped tool'lar, Claude Agent SDK
auth/self-repair akışı ve statik validation. İlk agent kabulü “S0 ekranına sayaç
ekle” isteğinden parent S0'a bağlı geçerli snapshot üretmektir. Shell API ve agent
entegrasyonu henüz uygulanmadı; sayaç snapshot'ı henüz üretilmedi. Agent kaynakları
çalıştırılmadan önce bu runner sınırı kullanılmalıdır.

## Faz 3 yerel kabulü tamamlandı — 1 Kasım 2026

Kullanıcı testleri birlikte, adım adım yapmamızı istedi. İlk çalışan S0 worker
yayını tamamlandı; kullanıcı indirip “Yeniden başlat ve uygula” sonrasında S0 ve
beklenen update kimliğini doğruladı. Kontrollü hata build’i
`4355f9c5-966f-4c5f-bb88-f21385bdce31` production’a yayınlandı; kullanıcının
ekran görüntüsünde fallback ve Morph düğmesi görüldü, kullanıcı panel erişimini
ve hatalı update kimliğini doğruladı. Geri dönüş için republish build’i
`23ac25e1-9c4c-4d96-9d0a-39775f437f21` tamamlandı. Kullanıcı ikinci cold restart
sonrasında S0 ve yeni republish update kimliğini, Embedded=false ve Acil
başlangıç=false değerlerini doğruladı. **Worker OTA/hata/rollback kabulü geçti.**
Agent entegrasyonu yok; Fly.io deploy yapılmadı.

- Snapshot: `16c06b91-b746-42b2-9643-860699429b83` (shell `1110a4b`, v2).
- Başarılı build: `2f992980-a587-483e-8f0a-81b335a11718`.
- Cihazda doğrulanmış çalışan/rollback group’u: `144c6d60-ca7b-4ee1-a6f5-da71e3ae4e7e`.
- Kullanıcının doğruladığı çalışan iOS update: `01a19450-4294-7582-a1cf-b596b21c05e5`.
- Kontrollü hata group’u: `583379f5-0693-46da-9857-f0e6fd364b83`.
- Kullanıcının cihazda doğruladığı hatalı iOS update: `01a19457-29c3-7570-96db-a7ba3273686b`.
- Şu an sunulan çalışan republish group’u: `d17fa62c-aaa6-4b71-ad7c-05286052fd95`.
- İki cold restart sonrası cihazda doğrulanan update: `01a19459-f9dd-76e2-bfb0-19de2e0e1dfc`.

İlk build `d5199129-01aa-4367-a8c8-e52fcac2dc52`, yayın başlamadan EAS’in
Git root uyarısının JSON çıktısına karışması nedeniyle failed/none oldu.
`EAS_PROJECT_ROOT` geçici monorepo köküne sabitlendi; gerçek izole workspace
preflight ve yedi worker testi geçti. İlk başarısız deneme geçmişte korundu;
yeni build başarıyla yayınlandı ve DB’ye eşlendi. Eski dirty OTA eşlenmedi.
Önceki otomatik onay engeli bu ilk yayın için çözüldü; yeniden onay istenmez.

Republish EAS’te başarılı oldu, ancak 27.2.0 komutu nested branch/runtime içeren
ham GraphQL kaydı döndürdüğü için ilk parser sonucu reddetti. Fail-closed akış
build’i `reconcile_required` yaptı. Çalışan kaynak HBC SHA-256 değeri yeni EAS
manifestiyle birebir doğrulandı; mevcut group `reconcile` ile aynı build’e bağlandı,
ikinci bir republish yapılmadı. Parser iki resmi çıktı biçimini de kimlik/runtime/
branch denetimlerini koruyarak destekliyor; typecheck/lint ve 8 worker testi geçti.
Güncel Docker image build’i ve ağ kapalı Linux container’da 8 worker testi geçti
(image `5d425fe7b89d`).

İlk tam yeniden başlatmada hata ekranı kaldı; uygulamayı açık bırakıp ikinci
restart sonrasında S0’a dönüldü. Talimatlar panelden check/fetch/reload yerine
tam cihaz yeniden başlatmasıyla verildi; cihaz sonuçları kullanıcı tarafından
doğrulandı. Son EAS/DB/Storage denetiminde bir snapshot, dört build/job geçmiş
kaydı, sıfır bekleyen/çalışan build job ve sıfır eksik yayın eşlemesi var.
Son 24 lint/typecheck görevi geçti; 6 shell, 8 worker ve Docker’da 8 worker testi,
hosted Storage/DB testinde 17 kontrol geçti. Branch `feat/expo-shell`, Faz 3
başlangıç commit’i `9e99d0e`. Bu devir notu, worker kodu, migration’lar ve kabul
kanıtlarıyla birlikte sürümlenir. Push/PR yapılmadı.

Faz 3’ün cihaz kabul kapısı kapandı. Sonraki kapsam Faz 4 hazırlığıdır;
güvenilmeyen agent kaynaklarından önce runner credential/filesystem izolasyonu
ele alınmalıdır. Bu oturumda agent entegrasyonuna başlanmadı.
Kabul: [docs/MORPH-V2-WORKER-ACCEPTANCE.md](docs/MORPH-V2-WORKER-ACCEPTANCE.md).
Detaylar: [docs/BUILD-WORKER.md](docs/BUILD-WORKER.md),
[kanıt JSON’u](docs/build-worker-evidence.json). Aşağıdaki kayıt yayın öncesidir.

## Faz 3 yayın öncesi devralma (tarihsel) — 1 Kasım 2026

Başlangıç `9e99d0e`, branch `feat/expo-shell`; çalışma ağacı başlangıçta temizdi.
Node `24.22.2` kullanıldı. Kalıcı S0 snapshot:
`16c06b91-b746-42b2-9643-860699429b83` (shell `1110a4b`, private Storage’da altı
nesne + DB satırı). İlk build/job oluşturuldu; build
`d5199129-01aa-4367-a8c8-e52fcac2dc52` hâlâ `queued`, EAS group alanı null.
Eski dirty OTA bu snapshot’a bağlanmadı.

Build worker, iki hosted migration, gerçek DB tipleri, transactional queue,
immutable yayın planı, autolinking/typecheck/export, EAS publish/republish ve
kesintide fail-closed uzlaştırma eklendi. 24 lint/typecheck, 6 shell ve 6 worker
testi, hosted testte 17 kontrol ve gerçek S0 iOS export’u geçti. Docker image build
ve ağ erişimi kapalı Linux container’da altı worker testi de geçti. Aynı kalıcı
snapshot’ın Linux container’da gerçek install/autolinking/typecheck/iOS export
zinciri ayrıca geçti (2 dosya, 2.332.693 byte; yayın yapılmadı).

**Production yayını otomatik onay incelemesince reddedildi; worker yayını
başlamadı.** S0 → kontrollü hata → çalışan worker group’una republish ve cihaz
cold restart kabulü için açık kullanıcı onayı gerekiyor. Son çalışan group hâlâ
`a7c9e227-c1d9-4fc5-b5fd-45f4d9a46407`; simülatör panelinde update
`01a19426-aebc-7008-a58a-e1498bc8ce05` tekrar görüldü. Agent entegrasyonu yok;
Faz 3 kabulü geçilmeden başlanmayacak. Commit/push/PR yapılmadı.

Kesin komutlar, sınırlar ve sonraki adımlar:
[docs/BUILD-WORKER.md](docs/BUILD-WORKER.md).
Kanıt: [docs/build-worker-evidence.json](docs/build-worker-evidence.json).
Aşağıdaki devralma bölümü Faz 3 öncesinin tarihsel durumudur.

## Güncel devralma — 1 Kasım 2026

Başlangıç commit'i `1110a4b`; çalışma ağacı temiz olarak doğrulandı.
Kullanıcı Morph v2'de native session restore ve signout davranışlarını da
cihazda doğruladı. Bu oturumda simülatörde S0 ve panelde `production`,
`morph-sdk58-v2`, `01a193f9-c9ef-7f90-874b-b6362c4a9c09` görüldü.

**Faz 2 kabulü tamamlandı.** Kullanıcının açık onayı sonrası kontrollü render
hatası yayınlandı; native fallback ve panel erişimi doğrulandı. Çalışan group
republish edildi; iki cihaz yeniden başlatması/cold launch sonunda S0 ve yeni
update kimliği panelde doğrulandı. Son group:
`a7c9e227-c1d9-4fc5-b5fd-45f4d9a46407`; çalışan iOS update:
`01a19426-aebc-7008-a58a-e1498bc8ce05` (production, v2, embedded/emergency=false).
İlk otomatik onay reddi kullanıcı onayıyla çözüldü; bekleyen onay yok.
Komutlar ve gözlemler: [docs/MORPH-V2-ACCEPTANCE.md](docs/MORPH-V2-ACCEPTANCE.md).
Kanıt: [docs/morph-v2-rollback-evidence.json](docs/morph-v2-rollback-evidence.json).

Sıradaki hazırlık tamamlandı: `pnpm snapshot:s0 <shell-commit>` yalnızca Git'te
sabitlenen kaynaklardan dosya/SHA-256 envanteri üretir. `1110a4b` kaydı
[docs/s0-source-1110a4b.json](docs/s0-source-1110a4b.json) içindedir.
Bu kayıt Storage snapshot veya DB build eşlemesi değildir; önceki dirty OTA'ya
sonradan kaynak eşlemesi sağlamaz. Sıradaki iş Faz 3 kalıcı S0 snapshot/build eşlemesi ve build worker’dır.
Worker/agent entegrasyonu başlatılmadı.

Aşağıdaki kayıtlar tarihseldir; bekleyen işler için bu bölüm esas alınır.

## Morph v2 OTA — 1 Kasım 2026

Kullanıcının küçük ekran değişikliği iOS için `production` channel/branch'ine,
`morph-sdk58-v2` runtime'ına yayınlandı. Group:
`096a7aee-47f2-4649-bfd9-30f6c25e5eda`; update:
`01a193f9-c9ef-7f90-874b-b6362c4a9c09`. Kullanıcı güncellemenin uygulanıp düzgün
çalıştığını doğruladı. Kaynak hash'leri ve yayın kaydı:
[docs/ota-2026-11-01.json](docs/ota-2026-11-01.json).
Morph v2 rollback ve native auth kabulü üstteki güncel kayıtta kapatıldı.

## Supabase bağlantısı ve auth — 31 Ekim 2026

Hosted proje `jvvejdvrgmtttfqwvulj` bağlandı; üç migration uygulandı, private
`snapshot_blobs` bucket'ı ve explicit grants doğrulandı, gerçek DB tipleri
üretildi. Mobil giriş/kalıcı session/refresh akışı eklendi; gerçek Auth/RLS/Storage
smoke testindeki 20 kontrol ve altı shell testi geçti. Public env için
`pnpm shell:env` kullanılır; server anahtarları mobil bundle'a dahil edilmez.
AsyncStorage native modülü nedeniyle güncel runtime `morph-sdk58-v2`'dir;
önceki v1/OTA kanıtları bu binary'nin kanıtı sayılmaz. Morph v2 release binary simülatöre kuruldu; CUA native pipe hatası nedeniyle
gerçek UI login/cold-restart/logout testi bekliyor. Native auth test kaydı:
[docs/SUPABASE-TEST.md](docs/SUPABASE-TEST.md). Worker/agent entegrasyonuna
başlanmadı. Aşağıdaki bölümler önceki teslimlerin tarihsel kayıtlarıdır.

## Morph yeniden adlandırması — 31 Ekim 2026

Uygulama adı Morph, workspace kapsamı `@morph/*`, native kimlikler `com.morph.shell`, URL scheme `morph` ve runtime `morph-sdk58-v1` olarak güncellendi. Önceki OTA kanıtları yeniden adlandırma öncesine aittir; Morph için yeni native build ve OTA kabul testi gerekir. Yeni EAS projesi `@tsdmrfth/morph-shell` (`700796af-417d-4d13-8ee2-f34cfe4f825c`) oluşturuldu; update URL bu projeye bağlandı. `production` channel ve branch kullanılır. Eski proje ve yayın geçmişi korunur. Doğrulama: 24 lint/typecheck görevi, iki shell testi ve iOS/Android export başarılı. Aşağıdaki önceki çalışma kayıtları Morph build doğrulaması değildir.

Tarih: 31 Ekim 2026

## Yeniden adlandırma öncesi 31 Ekim çalışma sonucu

Faz 2 shell kodu eklendi. `core/shell` korunan UI'ı, `core/user-app` S0 seed'ini,
`apps/shell` Expo host/config'i içeriyor. Node 24 LTS, SDK 58 ve workspace EAS
CLI 27.2.0 seçildi. S0 release binary iOS simülatöründe açıldı; gerçek OTA ekran
değişikliği, render hatasında panel erişimi ve çalışan group'u republish ederek
iki cold restart sonunda geri dönüş doğrulandı. Yeniden adlandırma öncesi EAS hedefi
`@tsdmrfth/sprout-shell`, `production` → `production-mvp`.

Komutlar: [SETUP.md](SETUP.md). Kanıt, kimlikler ve sınırlar:
[docs/SHELL-TEST.md](docs/SHELL-TEST.md), [kaynak hash kayıtları](docs/ota-evidence.json).
Repo S0 seed'inde, test cihazı/EAS doğrulanmış S1 republish'inde bırakıldı.
Supabase config olmadığı için auth/session, migration ve Storage doğrulaması
bekliyor. Yayınlar dirty working tree ile yapıldı; immutable shell commit'i ve
kalıcı snapshot/build eşlemesi hâlâ bekliyor. Push/PR/merge yapılmadı.
Worker/agent fazlarına başlanmadı.

**Aşağıdaki bölümler çalışma başındaki devralma kaydıdır. Güncel doğrulama için
üstteki test kaydını kullan.**

## Devralınan iş ve Git durumu

MVP kapsamı netleştirildi ve iki ana doküman uyumlu hâle getirildi. Sıradaki iş, Faz 2'de çalışan Expo shell oluşturmak ve worker/agent geliştirmesine geçmeden elle OTA güncelleme ile geri dönüşü kanıtlamak.

- Önceki branch: `docs/align-mvp-architecture`
- Mimari commit'i: `5e567cf` — `docs: align architecture and implementation plan with MVP scope`
- Devam branch'i: `feat/expo-shell`; yukarıdaki commit'ten oluşturuldu.
- Henüz push, PR veya merge yapılmadı.
- Bu handoff hazırlandığında Expo uygulama koduna başlanmadı.

Önce [MVP mimarisini](morph-snapshot-mimarisi.md), ardından [uygulama planının](morph-uygulama-plani.md) Faz 2–3 bölümlerini oku. [SETUP.md](SETUP.md) hesap kurulum adımlarını içerir; oradaki araçların kurulu olduğu veya hesapların bağlı olduğu ifadelerini güncel doğrulama kabul etme.

## Repo şu anda ne içeriyor?

| Alan | Mevcut durum |
|---|---|
| pnpm / Turborepo / TS / ESLint | Monorepo yapılandırması var |
| `apps/shell` | Yalnızca placeholder `src/index.ts`; Expo/React bağımlılığı veya çalışan ekran yok |
| `apps/backend-api`, `apps/agent-worker`, `apps/build-worker`, `apps/cli` | Placeholder giriş dosyaları |
| `core/` | Yalnızca README; shell kaynakları ve S0 seed henüz yok |
| `packages/shared-types` | Snapshot, build, job ve user-app tipleri var |
| `packages/db` | Supabase client var; `generated-types.ts` placeholder |
| `packages/logger` | Temel structured logger var |
| `packages/shell-api`, `packages/validation` | Placeholder |
| `supabase/migrations` | Başlangıç şeması ve kullanıcıya ait satırları okuma RLS politikaları var |

Supabase migration'larının uygulanması, Storage kurulumu, EAS proje/channel bağlantısı ve cihaz/simülatör kullanılabilirliği doğrulanmadı. Secret değerlerini yazdırmadan ve repoya eklemeden bu durumu kontrol et.

## Sabit MVP kararları

- Tek kullanıcı ve tek test cihazı; EAS `production` channel'ı. Bağlı EAS branch ayrıca doğrulanır; Git branch'iyle karıştırılmaz.
- Custom updates-server veya `activeSnapshotId` alanı eklenmez. İkinci bağımsız kullanıcıdan önce kullanıcı başına dağıtıma geçilmelidir.
- Snapshot tam ve immutable kaynak ağacıdır. Shell commit'i, snapshot, runtime ve lockfile hash'i build girdilerini sabitler.
- Agent yalnızca `user-app/` altında değişiklik yapar. Shell kaynakları agent workspace'inde bulunmaz; shell API tipleri salt-okunurdur.
- Shell ve user-app aynı JS runtime'ında çalışır. Error boundary render hatalarını karşılar; sonsuz döngü veya başlangıç hatası için shell erişimi garantisi verilmez.
- Floating overlay yeni istek ve job durumunu sunar. Uygulama içi sürüm seçme/rollback ekranı MVP sonrasıdır.
- Rollback, çalışan EAS update group'unu aynı channel'a republish eder; kaynak yeniden derlenmez. Cihazın indirip yeniden başlaması gerekir.
- Yayın hedefinin doğruluk kaynağı EAS'tir; cihazın çalıştırdığı update ayrı izlenir. DB'deki en yeni build otomatik aktif sürüm sayılmaz.
- Republish'in yeni group kimliği aynı snapshot'a bağlı yeni `builds` geçmiş kaydıyla eşlenir. EAS yayını ve DB kaydı atomik değildir; eksik eşleme yeni üretimden önce uzlaştırılır.
- Tek `running` job index'i bütün agent → build/publish zincirini serileştirmez. Sonraki isteği zincir tamamlanana kadar bekletmek ileride orkestrasyonun sorumluluğudur.

## İlk çalışma sırası

1. **Ortamı doğrula.** `.nvmrc` ve `package.json` Node 20 istiyor; önceki kontrolde aktif Node `v26.7.0`, pnpm `11.6.0` idi. Expo SDK, Node ve pnpm uyumluluğunu uygulamaya başlamadan kontrol et. Gerekli sürüm değişikliğini gerekçesiyle birlikte yapılandırmalara işle; mevcut engine uyarısını sessizce geçme.
2. **Minimal Expo projesini oluştur.** `apps/shell` workspace adını ve ortak yapılandırmaları koru. SDK/EAS CLI sürümlerini ve monorepo/Metro ayarlarını güncel resmi dokümanlardan doğrula. Çalıştırma komutlarını repo dokümantasyonuna ekle.
3. **Shell ile S0 sınırını kur.** Sabit shell kaynaklarını `core/` içinde, boş ama çalışan user-app seed'ini açıkça ayrılmış bir dizinde tut. `apps/shell` bunları geliştirmede çalıştırsın. İleride build worker aynı shell'i commit'ten alabilmeli.
4. **Korunan UI'ı oluştur.** `<UserApp />` mount noktası, yalnızca user-app'i saran render error boundary ve boundary dışında floating istek/job durumu overlay'i ekle. Backend henüz olmadığı için istek gönderildi veya job çalışıyor gibi sahte başarı gösterme; entegrasyonun beklediğini açıkça belirt.
5. **Auth/session bağlantısını hazırla.** Gerçek Supabase yapılandırması varsa oturum akışını bağla. Yoksa UI ve shell ayrımı üzerinde ilerle; gerçek auth doğrulamasını bekleyen iş olarak kaydet. Service-role anahtarını mobil bundle'a dahil etme; mevcut sunucu client'ını doğrudan mobil oturum istemcisi sayma.
6. **EAS Update'i bağla.** Proje kimliği, update URL'si, runtime, channel ve bağlı branch'i doğrula. Seçilen SDK/CLI için environment ve publish komutlarını sabitle. Gerçek hesap/cihaz gerektiren eksikleri somut olarak kaydet.
7. **Elle OTA ve geri dönüşü kanıtla.** Küçük bir ekran değişikliğini yayınla, cihazda update kimliğini doğrula; ardından kontrollü hata ve önceki çalışan group'a EAS CLI ile republish senaryosunu çalıştır. Bu aşamada `apps/cli` sarmalayıcısı gerekli değil.

## Kabul kriterleri ve kanıt

- Update destekli binary cihaz veya simülatörde S0'ı açar. Expo Go tek başına OTA kabul testi değildir.
- Kontrollü UserApp render hatasında fallback ve floating overlay erişilebilir kalır.
- Elle yayınlanan ekran değişikliği cihazda görülür; channel, runtime ve çalışan update kimliği kaydedilir.
- Önceki çalışan group republish edildikten sonra cold restart ile çalışan sürüme dönülür. Tek yeniden başlatmada döneceği varsayılmaz; gerçek cihaz davranışı kaydedilir.
- Manuel aşamada S0/kaynak commit'i ile yayın ve republish group kimlikleri test notunda eşlenir. Kalıcı DB eşlemesi build worker/backend aşamalarında uygulanır.
- Kullanılan sürümler, komutlar, test platformu ve başarısız/bekleyen adımlar kaydedilir; token veya secret eklenmez.

Faz 3 bu senaryoyu worker yayınlarıyla tekrar doğrular. Bu kabul kriteri geçilmeden agent entegrasyonuna başlanmaz. Admin CLI sarmalayıcısı Faz 6'dadır.

## Doğrulama durumu

Önceki repo incelemesinde `pnpm turbo run typecheck lint --force` başarılıydı: 20 görev, sıfır cache kullanımı. O çalıştırma Node 26 altında engine uyarısı verdi. Bu sonuç mevcut iskeletin kontrolüdür; Expo, migration, OTA veya cihaz davranışı doğrulaması değildir.

Mimari düzenlemesinde ve bu handoff'ta uygulama kodu değişmedi. Doküman bağlantıları ve `git diff --check` kontrol edildi. Expo kodu eklendikten sonra lint/typecheck kontrollerini, hedef platform bundle doğrulamasını ve yukarıdaki cihaz senaryolarını çalıştır.

Bu teslimin kapsamı çalışan shell ve elle OTA/rollback kanıtıdır. Agent SDK, worker container'ları, job kuyruğu, backend endpoint'leri ve çok kullanıcılı dağıtım sonraki aşamalardır.
