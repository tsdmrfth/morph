# Morph — Expo Shell Handoff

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
