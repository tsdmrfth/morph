# Sprout — Snapshot Tabanlı Kod Mimarisi (MVP)

## 1. Karar, Hedef ve Kapsam

Sprout, kullanıcının doğal dil isteğiyle kendi mobil uygulamasını değiştirdiği bir sistemdir. Agent, kullanıcı uygulamasının React Native/TypeScript kaynaklarını değiştirir; ana ekran, navigasyon, bileşenler ve state bu alana dahildir. Kullanıcı uygulaması tam ve immutable kaynak snapshot'larıyla sürümlenir.

**İlk MVP tek kullanıcı ve tek test cihazıyla çalışır.** OTA dağıtımı EAS Update'in tek `production` channel'ı ve ona bağlı branch üzerinden yapılır. Custom updates-server, kullanıcı başına OTA ve veritabanında aktif snapshot pointer'ı bu sürümün kapsamında değildir. Rollback, önceden yayınlanmış çalışan EAS update group'unu aynı channel'a yeniden yayınlamaktır; kaynaklar yeniden derlenmez.

Bu doküman MVP'nin mimari sözleşmesini, [uygulama planı](something-app-uygulama-plani.md) ise teknoloji seçimlerini ve yapım sırasını tanımlar. İkisindeki kapsam aynıdır. Buradaki davranışlar hedef tasarımdır; mevcut kodun tamamlandığı anlamına gelmez.

| MVP kapsamı | MVP sonrası |
|---|---|
| React Native / Expo / TypeScript | Birbirinden bağımsız çok kullanıcılı dağıtım |
| Tam kaynak snapshot'ı, sabit shell commit'i ve lockfile | Custom per-user OTA ve yetkili manifest/asset erişimi |
| Tek kullanıcı/test cihazı, tek EAS channel | Filo genelinde shell uyumluluğu ve rebuild |
| Floating istek overlay'i ve render error boundary | Uygulama içinden sürüm seçme/rollback arayüzü |
| Admin CLI üzerinden rebuild yapmadan republish | Native watchdog ve shell API sürümleme |
| Postgres job kuyruğu ve kullanıcı başına tek çalışan iş | Content-addressed blob depolama optimizasyonu |

İkinci bağımsız test kullanıcısı eklenmeden önce per-user OTA tasarlanmalı ve doğrulanmalıdır. Aynı channel'daki cihazlar kullanıcı kimliğine göre farklı bundle almaz.

## 2. Uygulama Sınırı

```text
Native binary
  |
  +-- app-shell (git, agent tarafından değiştirilemez)
  |     |- Auth ve session
  |     |- Standart expo-updates istemcisi (EAS production channel)
  |     |- Floating request overlay ve job durumu
  |     |- UserApp render error boundary ve hata raporlama
  |     `- Derleme sırasında bağlanan <UserApp />
  |
  `-- user-app (snapshot'tan derlemeye dahil edilir)
        |- App.tsx
        |- src/navigation/
        |- src/screens/
        |- src/components/
        |- src/state/
        `- package.json ve lockfile
```

Shell kaynakları `core/` altında versiyonlanır; `apps/shell` geliştirme sırasında çalıştırılan Expo projesidir. S0, shell ile birlikte git'te tutulan boş ama çalışan ilk user-app seed'idir. Build worker, sabitlenen shell commit'i ile seçilen snapshot'ı birleştirir. Cihaz kaynak snapshot'ı indirip çalıştırmaz; shell ve user-app'i içeren derlenmiş OTA bundle'ı çalıştırır.

Shell overlay'i, `UserApp` error boundary'sinin dışında ve üstünde render edilir. Agent workspace'inde shell kaynakları, native proje/config, signing anahtarları ve update ayarları bulunmaz; agent'a yalnızca salt-okunur shell API tipleri verilir. Yazılabilir alan `user-app/` ile sınırlıdır.

Bu sınır bir runtime sandbox değildir. User-app ve shell aynı React Native JS runtime'ında çalışır; sonsuz döngü, başlangıç hatası veya global yan etki shell'i de etkileyebilir. Render hatasında fallback ve istek overlay'i erişilebilir kalmalıdır; tüm hata sınıflarında bu garanti verilmez. Bu nedenle MVP'nin bağımsız kaçış yolu admin CLI'dır. Hassas veriler ve yetkili işlemler backend oturumu ve sahiplik kontrolleriyle korunur.

## 3. Kalıcı Model ve Aktif Sürüm

Alan adları burada TypeScript gösterimindedir; migration'larda snake_case kullanılır.

```text
user_apps
|- userId (PK)
|- activeRuntimeVersion
`- updatedAt

app_snapshots
|- id (PK), userId, parentSnapshotId
|- baseShellCommit, runtimeVersion
|- sourceManifestHash, dependencyLockHash
|- status: valid | invalid (yalnızca içerik geçerliliği)
|- requestSummary
`- createdAt

builds
|- id (PK), userId, snapshotId
|- shellCommit, runtimeVersion, dependencyLockHash
|- status: queued | running | succeeded | failed
|- easUpdateGroupId
|- logsUrl
`- createdAt

jobs
|- id (PK), userId
|- type: agent | build
|- status: queued | running | succeeded | failed
|- payload, attempt, availableAt
|- lockedBy, lockedAt
`- createdAt, updatedAt

snapshot_blobs (Supabase Storage)
  snapshots/{userId}/{snapshotId}/{path}
```

Snapshot manifesti her dosyanın yolunu ve SHA-256 hash'ini taşır. Snapshot oluşturulduktan sonra kaynakları değiştirilmez. Build girdileri `{ snapshotId, shellCommit, runtimeVersion, dependencyLockHash }` olarak sabitlenir; worker yürütme sırasında değişken bir aktif snapshot pointer'ı okumaz.

**Yayın hedefinin doğruluk kaynağı EAS channel/branch ve update group bilgisidir.** `builds` tablosu snapshot ile EAS yayını arasındaki geçmiş eşlemesini tutar; en yeni DB satırı otomatik olarak aktif sürüm sayılmaz. Cihaz indirip uygulayana kadar eski sürümde kalabilir. Cihazın çalıştırdığı update kimliği ile channel'ın sunduğu sürüm ayrı bilgilerdir.

Yeni istek için backend, EAS'in sunduğu uyumlu update group'unu `builds.easUpdateGroupId` üzerinden kaynak snapshot'a eşler ve job payload'ında base snapshot'ı sabitler. İlk kurulumda base S0'dır. Cihaz eski bir update çalıştırıyorsa istek başlamadan önce bu durum gösterilir ve güncel sürüme geçmesi istenir. EAS yayını ile DB eşlemesi eksikse yeni üretim durdurulur ve kayıt uzlaştırılır; sessizce son snapshot seçilmez. Rollback sonrasında da base aynı yöntemle bulunur.

Kuyruk, `availableAt` ve `FOR UPDATE SKIP LOCKED` ile claim edilir. Mevcut `jobs_one_running_per_user` partial unique index'i aynı kullanıcı için iki `running` satırını engeller. Bu index tek başına bütün agent → build zincirini serileştirmez: orkestrasyon, önceki isteğin build/publish veya hata sonucu tamamlanmadan sonraki agent işini başlatmamalıdır. CLI rollback de çalışan zincirle çakışmamalıdır.

## 4. İstek Akışı

1. Backend oturumu doğrular, önceki zincirin tamamlandığını ve cihazın güncel sürümde olduğunu kontrol eder. Base snapshot S12 sabitlenerek agent job'ı açılır.
2. Agent worker S12'yi geçici `user-app/` workspace'ine materialize eder ve salt-okunur shell API tiplerini ekler. Shell kaynakları workspace'e kopyalanmaz.
3. Agent `user-app/` kaynaklarını değiştirir. Workspace dışına yazma, path traversal ve shell/native ayarlarını değiştirme girişimleri reddedilir.
4. Validator dosya manifestini ve dependency politikasını kontrol eder; yeni immutable snapshot S13 kaydedilir. Başarısızlıklar sınırlı self-repair döngüsüne verilir.
5. Build job'ı S13, shell commit'i, runtime ve lockfile hash'iyle açılır. Agent job'ı tamamlanır; sonraki istek bu build'in sonucunu bekler.
6. Build worker sabit girdilerden Expo projesini oluşturur, kilitli bağımlılıkları kurar, native uyumluluğunu ve derlemeyi doğrular.
7. Worker EAS Update ile hedef channel'a yayınlar; dönen update group kimliği `builds.easUpdateGroupId` alanına yazılır. Yayın ve DB kaydı tek transaction değildir; belirsiz sonuçlar yeniden yayınlamadan önce EAS üzerinden uzlaştırılır.
8. Shell güncellemeyi kontrol eder, indirir ve kullanıcı onayıyla yeniden yükler. Publish başarısı cihazın yeni sürümü çalıştırdığının kanıtı değildir; cihazda ayrıca doğrulanır.

Cihaz push bildirimi bu MVP akışının gereği değildir. Sonraki bir yerleşim veya navigasyon isteği de aynı kaynak snapshot akışından geçer; ayrı bir layout pointer mekanizması yoktur.

## 5. Shell ve Rollback

MVP'de floating overlay yeni istek ve job durumunu sunar. Sürüm listeleme ve rollback admin CLI'ın sorumluluğundadır; uygulama içi sürüm/rollback ekranı ertelenmiştir.

CLI, başarılı bir build'in `easUpdateGroupId` değerini seçer ve runtime uyumluluğunu kontrol ederek aynı hedef channel'a republish eder. Yeni kaynak snapshot'ı veya yeniden derleme gerekmez. Republish sonucu yeni EAS update group kimliği, aynı kaynak snapshot'a bağlı yeni bir `builds` geçmiş kaydıyla izlenir; bu kaydın işlemi republish'dır, gerçek bir derleme çalıştırılmaz. Yeni kimlik kaydedilemezse sonraki üretimden önce EAS/DB eşlemesi uzlaştırılır.

Rollback, DB'de `activeSnapshotId` değiştirme veya bütün cihazlarda anında atomik geri dönüş değildir. Cihazın yayını indirmesi ve yeniden başlaması gerekir. CLI uygulama JS'inden bağımsız çalışır; bozuk bundle'dan cihazın geri gelebilmesi Faz 3'te gerçek update destekli binary üzerinde cold restart senaryosuyla doğrulanır. Faz 2'de bu akış EAS CLI ile elle denenir; Faz 3'te worker yayınlarıyla tekrarlanır. `apps/cli` sarmalayıcısı Faz 6'da eklenir. Bu doğrulanmadan agent entegrasyonuna geçilmez.

## 6. Validasyon ve Dependency Politikası

- **Dosya sınırı:** Agent yalnızca `user-app/` altında değişiklik yapar. Shell kaynakları workspace'te bulunmaz; API tipleri salt-okunurdur. Symlink ve normalize edilmiş yollar da sınır kontrolüne dahildir.
- **Native uyumluluk:** Dependency/autolinking taraması ve config kontrolleri native değişiklik gerektiriyorsa OTA yayınlanmaz. Job/build `failed` olur; `native_binary_required` nedeni loglarda raporlanır. Ayrı bir DB status değeri eklenmez.
- **Deterministik girdiler:** Snapshot lockfile'ı ve hash'i build boyunca korunur. Native modül veya binary'de bulunmayan yetenek gerektiren istek yeni binary ihtiyacı olarak bildirilir.
- **Derleme:** Typecheck ve Expo/Metro bundle doğrulaması worker'da çalışır. Asset/import çözümleme, süre, bellek ve bundle boyutu limitleri uygulanır.
- **Self-repair:** Derleme/politika hataları aynı agent session'ına verilir; deneme sayısı sınırlıdır.

Lifecycle scriptlerini kapatmak, paket JavaScript'ini güvenilir veya sandbox içinde yapmaz. İzole worker ve istemci runtime sınırları ayrı ele alınır.

## 7. Build ve OTA Sözleşmesi

Build worker `{ shellCommit, snapshotId, runtimeVersion, dependencyLockHash }` girdileriyle shell ve user-app'i birleştirir. EAS Update'in export/bundle adımı worker ortamında çalışır; EAS yayınları ve asset'leri barındırır ve update manifestini sunar. Ayrı bir custom update endpoint'i yazılmaz.

MVP'de channel `production` olarak sabittir; bağlı EAS branch açıkça doğrulanır. EAS branch, Git branch'iyle aynı kavram değildir. Publish komutu channel'ı veya onun bağlı olduğu branch'i hedefler; bir channel adı doğrudan branch adı varsayılmaz. Kesin komutlar ve environment ayarları Faz 2–3'te seçilen Expo SDK/EAS CLI sürümüyle sabitlenir.

EAS, platform/runtime uyumuna göre update sunar; bu dağıtım kullanıcı bazında yetkilendirme sağlamaz. Backend ve Supabase veri erişimi yine kullanıcı oturumuyla korunur. Runtime veya native uyumsuzluk OTA ile giderilmeye çalışılmaz.

Referanslar: [branch/channel ilişkisi](https://docs.expo.dev/eas-update/eas-cli/), [rollback](https://docs.expo.dev/eas-update/rollbacks/), [CLI komutları](https://docs.expo.dev/eas/cli/).

## 8. MVP Sonrası Geçiş

İkinci bağımsız test kullanıcısı eklenmeden önce kullanıcı başına dağıtım zorunludur. Hedef, doğrulanmış oturumdan kullanıcıyı çıkaran custom Expo Updates endpoint'i veya eşdeğer dağıtım izolasyonudur. Manifest ve asset erişimi yetkilendirilir; runtime uyumluluğu korunur.

Bu geçiş yalnızca bir publish komutu değişikliği değildir. Aktif snapshot/yayın ilişkisi, rollback geçmişi, manifest adresleri ve yetkilendirme için veri modeli ve migration gerekir. Snapshot kaynakları, sabit build girdileri ve lockfile yaklaşımı korunur; `easUpdateGroupId` kullanan yayın geçmişi yeni dağıtım modeline taşınır. Ayrıntılı şema bu geçişte tasarlanır.

Filo genelinde shell rebuild, native watchdog, shell API semver ve content-addressed depolama bu MVP'ye dahil değildir. MVP'de shell/runtime değişikliği tek test snapshot'ıyla yeniden build ve cihaz doğrulaması gerektirir.

## 9. İlk Kabul Kriterleri

Agent geliştirmesine başlamadan önce:

1. Update destekli Expo binary cihazda veya simülatörde açılır; S0 user-app render edilir.
2. UserApp render hatasında shell fallback ve istek overlay'i erişilebilir kalır.
3. Küçük bir ekran değişikliği EAS üzerinden yayınlanır; cihazın yeni update'i çalıştırdığı doğrulanır.
4. Kontrollü bozuk bundle sonrasında CLI'dan önceki çalışan group republish edilir; cold restart ile cihazın toparlandığı doğrulanır.
5. EAS update group → build → kaynak snapshot eşlemesi yayın ve rollback sonrasında izlenebilir kalır.

Bu kriterler hedef davranışlardır; mevcut iskelette henüz uygulanmamıştır.
