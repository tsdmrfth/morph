# Morph — Expo Shell Handoff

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
