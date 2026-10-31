# Sprout — Expo Shell Handoff

Tarih: 31 Ekim 2026

## Devralınan iş ve Git durumu

MVP kapsamı netleştirildi ve iki ana doküman uyumlu hâle getirildi. Sıradaki iş, Faz 2'de çalışan Expo shell oluşturmak ve worker/agent geliştirmesine geçmeden elle OTA güncelleme ile geri dönüşü kanıtlamak.

- Önceki branch: `docs/align-mvp-architecture`
- Mimari commit'i: `5e567cf` — `docs: align architecture and implementation plan with MVP scope`
- Devam branch'i: `feat/expo-shell`; yukarıdaki commit'ten oluşturuldu.
- Henüz push, PR veya merge yapılmadı.
- Bu handoff hazırlandığında Expo uygulama koduna başlanmadı.

Önce [MVP mimarisini](something-app-snapshot-mimarisi.md), ardından [uygulama planının](something-app-uygulama-plani.md) Faz 2–3 bölümlerini oku. [SETUP.md](SETUP.md) hesap kurulum adımlarını içerir; oradaki araçların kurulu olduğu veya hesapların bağlı olduğu ifadelerini güncel doğrulama kabul etme.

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
