# Morph — Uygulama Planı (MVP)

Bu doküman, [snapshot mimarisindeki](morph-snapshot-mimarisi.md) MVP sözleşmesinin yapım sırasıdır. İlk sürüm tek kullanıcı/test cihazı ve tek `production` EAS channel ile çalışır. Rollback, admin CLI'dan önceki çalışan update group'unu republish etmektir; custom OTA, aktif snapshot pointer'ı ve uygulama içi rollback ekranı MVP sonrası kapsamındadır.

**Mevcut durum (2 Kasım 2026):** Faz 1, [Faz 2 native kabulü](docs/MORPH-V2-ACCEPTANCE.md) ve [Faz 3 yerel worker kabulü](docs/MORPH-V2-WORKER-ACCEPTANCE.md) tamamlandı. Kalıcı S0, hosted kuyruk, worker yayın/hata/republish ve EAS/DB uzlaştırması doğrulandı. Kullanıcı ikinci cold restart sonrasında S0, yeni republish update kimliği ve embedded/emergency=false değerlerini doğruladı. Eski dirty OTA S0 envanterine bağlanmadı. [Worker kaydı](docs/BUILD-WORKER.md) Faz 3 kabulünü anlatır; agent/backend devamı aşağıdadır. Fly.io deployment yok.

Faz 4 hazırlığında [yerel runner credential/filesystem izolasyonu](docs/RUNNER-ISOLATION.md)
eklendi ve saldırı testleriyle/gerçek S0 export'uyla doğrulandı. Snapshot kodu
secretsız ve ağ kapalı container'da, EAS ise temiz committed publisher'da çalışır.
Ardından shell-api `.d.ts`, scoped araçlar, Claude Agent SDK auth/self-repair ve
statik validation eklendi. [Yayınsız yerel agent kabulü](docs/AGENT-WORKER.md)
geçti: gerçek Sonnet çağrısından parent S0'a bağlı tam snapshot üretildi ve ağ
kapalı runner'da typecheck/iOS export doğrulandı. Yeni snapshot
`49d4cb53-3430-4406-b766-12882d1124fa` yalnızca yerel artifact'tır;
hosted yazma/yayın/deployment yapılmadı. Eski S0 shell/lock girdileri korunur.

Backend/kalıcılık devamında authenticated request intake/polling, agent job
consumer, parent koruyan create-only child upload/readback ve ortak enqueue
kilidi eklendi. [Yerel backend regresyonu](docs/AGENT-BACKEND.md) gerçek izole
validation/export ile geçti; auth/DB/Storage/EAS fixture'dır. Migration yerel
PostgreSQL'de doğrulandı; 2 Kasım'da kullanıcı hosted yazmayı açıkça onayladı.
Migration uygulanıp gerçek DB tipleri üretildi. Authenticated request → gerçek
Sonnet → izole validation/export → kalıcı geçerli child/polling/readback kabulü
[geçti](docs/agent-backend-evidence.json). Bu ilk kabul yayınsızdı; sonraki mobil/EAS kabulü aşağıda kayıtlıdır. Fly.io deployment yok.

2 Kasım devamında kullanıcı EAS yayınını ve canlı logları kapsama aldı. Mobil
panel authenticated intake, 1 sn owner-scoped log polling ve update ID eşlemesine
bağlandı. Agent → validation → kalıcı child → build → EAS zinciri ve request kilidi
publication/reconciliation sonuna kadar tamamlandı. Yeni committed shell
`278e511` ile gerçek HTTPS + SDK + EAS kabulü [geçti](docs/mobile-publish-evidence.json).
Fiziksel telefon cold restart/istek/etkileşim kabulü bekliyor. Yerel HTTPS test
servisleri açık; Fly.io deployment yapılmadı. [Telefon adımları](docs/MOBILE-LIVE-REQUESTS.md).

## 1. Teknoloji Kararları

| Alan | Karar | Gerekçe |
|---|---|---|
| Monorepo | pnpm workspaces + Turborepo | 2026 standardı; internal paketler derlenmeden plain TS olarak paylaşılır, Metro transform eder, Turborepo cache'ler. |
| DB / Auth / Storage | Supabase (Postgres + Auth + Storage + RLS) | Tek platform, en hızlı ayağa kalkış, RLS ile kullanıcı izolasyonu bedava geliyor. |
| Build execution | Kendi yönetilen Docker worker'ları (Fly.io Machines) | Native tooling (Expo export, dependency install, autolinking taraması) üzerinde tam kontrol. |
| OTA dağıtımı (MVP) | Custom updates-server YOK — `eas update` CLI, tek channel | MVP'de tek eşzamanlı kullanıcı/test cihazı var, per-user bundle ihtiyacı yok. `eas update`'in export/bundling adımı Expo'nun sunucusunda değil, build-worker'ın kendi container'ında çalışır — Expo'ya devredilen tek şey barındırma + manifest servis etme + rollback komutları. Bkz. §6 için MVP-sonrası geçiş notu. |
| Job queue | Postgres-tabanlı kuyruk (`jobs` tablosu + `FOR UPDATE SKIP LOCKED`) | Ek bir altyapı parçası (Redis) gerekmiyor — zaten kullandığımız Supabase Postgres'in üzerine kuruluyor. Kullanıcı başına tek eşzamanlı iş kısıtı, `running` durumu için partial unique index ile DB seviyesinde zorlanır (bkz. §4). |
| Coding agent | Claude Agent SDK — varsayılan Sonnet, ardışık self-repair başarısızlığında Opus'a yükselt | Maliyet/kalite dengesi; çoğu istek Sonnet ile çözülür. |
| Agent auth | Lokalde Claude Code CLI oturumu (Pro/Max subscription); deploy'da `ANTHROPIC_API_KEY` | Bkz. §2 — bu bir env-based soyutlama, kod değişikliği değil. |
| Admin/rollback arayüzü | CLI (`apps/cli`) | MVP'de tek kullanıcı sen olduğun için yeterli, en hızlı yazılan. |
| Native tespiti | Autolinking taraması (kurulum sonrası) | Mimarinin §6 bölümündeki yaklaşım esas alınır; "binary'de linklenmiş modül manifesti" rafine edilmesi sonraya. |

## 2. Claude Agent SDK Kimlik Doğrulama Tasarımı

`agent-worker`, auth modunu env'den okur:

```
AGENT_AUTH_MODE=subscription   # yalnızca yerel kişisel Claude Code CLI oturumu
AGENT_AUTH_MODE=api_key        # deploy: ANTHROPIC_API_KEY ile Claude Platform üzerinden pay-as-you-go
```

**Kural:** `subscription` modu yalnızca lokalde, sen tek kullanıcıyken kullanılır. Backend deploy edilip gerçek bir istek başka bir kullanıcıdan geldiği an — beta olsa bile — `api_key` moduna geçilir. Bu hem rate limit hem kullanım şartları gereği. Faz 4'te bu soyutlamayı en baştan kur ki geçiş bir satırlık config değişikliği olsun.

Güncel resmî [SDK quickstart/auth](https://code.claude.com/docs/en/agent-sdk/quickstart)
ürünlerde claude.ai login/rate limit sunmayı ön onaya bağlar. Yerel kişisel CLI
oturumu genel kullanıcı auth yöntemi değildir; maliyet veya kota garantisi
verilmez. Auth modunun zorunlu ve yerel kullanımın açık olması kodda denetlenir.
Uygulanan sınırlar ve resmî SDK referansları [agent kaydında](docs/AGENT-WORKER.md).

## 3. Monorepo Yapısı

```
morph/
├── apps/
│   ├── shell/              # Expo/RN app-shell: auth, standart expo-updates istemcisi
│   │                       #   (tek EAS channel'a bağlı), floating istek overlay'i,
│   │                       #   UserApp render error boundary, S0 seed
│   ├── backend-api/        # İstek intake, job orkestrasyonu, snapshot/build durumu
│   ├── agent-worker/       # Claude Agent SDK loop: workspace materialize → kodlama →
│   │                       #   self-repair; Docker'da izole çalışır
│   ├── build-worker/       # core+snapshot materialize → dependency install/native tespit →
│   │                       #   Metro/Expo export → `eas update` ile publish; Docker'da izole çalışır
│   └── cli/                # Admin: snapshot/build listele, job izle, rollback tetikle
│                           #   (eas update rollback komutlarını sarmalar)
│
├── packages/
│   ├── shell-api/          # Agent'a .d.ts olarak verilen sabit yüzey: FeatureProps,
│   │                       #   storage/http/telemetry adapter sözleşmesi (kod değil, tip)
│   ├── shared-types/       # Snapshot, Build, Job gibi ortak tipler
│   ├── validation/         # Deny-list statik analiz + dosya sınırı kontrolü (agent-worker kullanır)
│   ├── db/                 # Supabase client wrapper + generated types + migration'lar
│   ├── logger/             # Ortak structured logging
│   ├── config-typescript/  # Paylaşılan tsconfig taban(lar)ı
│   └── config-eslint/      # Paylaşılan eslint config
│
├── core/                   # Shell'in gerçek kaynak kodu (app-shell) — apps/shell'in
│                           #   immutable çekirdeği, agent'ın asla göremediği kısım
├── turbo.json
├── pnpm-workspace.yaml
└── package.json
```

Not: `core/` bilinçli olarak `apps/shell` dizininin *altında değil*, ayrı bir üst-düzey klasör — çünkü build-worker onu belirli bir git commit'ten checkout eder, `apps/shell` ise geliştirme sırasında çalıştırdığın Expo projesinin kendisidir. İkisi aynı kaynağı farklı amaçlarla kullanır; net ayrım kafa karışıklığını önlüyor.

## 4. Veri Modeli (Supabase)

MVP'de OTA servis/rollback sorumluluğu EAS Update'in kendi channel/update-group mekanizmasında yaşıyor (bkz. §6) — bu yüzden "kim aktif" bilgisini tutan ayrı bir `activations` tablosuna MVP'de gerek yok; EAS zaten source of truth. Bizim tablolarımız sadece kendi tarafımızdaki geçmişi (hangi snapshot hangi build'e, hangi build hangi EAS update group'una gitti) izlemek için var.

```
user_apps
├── userId (PK)
├── activeRuntimeVersion
└── updatedAt

app_snapshots
├── id (PK)
├── userId
├── parentSnapshotId
├── baseShellCommit
├── runtimeVersion
├── sourceManifestHash
├── dependencyLockHash
├── status                  -- valid | invalid   (SADECE içerik geçerliliği)
├── requestSummary
└── createdAt

builds
├── id (PK)
├── userId, snapshotId
├── shellCommit, runtimeVersion, dependencyLockHash
├── status                  -- queued | running | succeeded | failed
├── easUpdateGroupId        -- `eas update` çıktısından; rollback bu id ile republish edilir
├── logsUrl
└── createdAt

jobs                        -- kuyruğun kendisi (Postgres-tabanlı, Redis yok)
├── id (PK)
├── userId
├── type                    -- agent | build
├── status                  -- queued | running | succeeded | failed
├── payload (jsonb)
├── attempt
├── availableAt             -- retry/backoff zamanlaması; worker sadece availableAt <= now() olanı claim eder
├── lockedBy, lockedAt      -- worker'ın claim bilgisi
└── createdAt / updatedAt

-- Kullanıcı başına tek eşzamanlı iş, DB seviyesinde zorlanır:
CREATE UNIQUE INDEX jobs_one_running_per_user
  ON jobs (userId) WHERE status = 'running';
```

Worker, `SELECT ... FROM jobs WHERE status='queued' AND availableAt <= now() FOR UPDATE SKIP LOCKED LIMIT 1` ile bir satır claim eder ve `status='running'` yapar; yukarıdaki partial unique index, aynı kullanıcı için ikinci bir `running` satırı oluşmasını constraint ihlali olarak engeller — worker bu durumda bir sonraki job'a geçer.

**Rollback:** `apps/cli`'den, geri dönülmek istenen `builds` satırındaki `easUpdateGroupId`'yi `eas update:republish` (veya eşdeğer channel rollback komutu) ile aynı channel'a yeniden yayınlamak. Rebuild veya DB pointer-flip yoktur; cihazın update'i indirip yeniden başlaması gerekir. Yeni update group kimliği aynı snapshot'a bağlı yeni bir `builds` geçmiş kaydına yazılır. EAS yayını ile DB kaydı atomik olmadığından eksik eşlemeler yeni üretimden önce uzlaştırılır.

Yeni isteğin base snapshot'ı EAS'in sunduğu uyumlu update group ile `builds.easUpdateGroupId` eşlemesinden bulunur; ilk kurulumda S0 kullanılır. Cihaz eski bir sürümdeyse güncellemesi istenir. Son oluşturulan DB satırı aktif sürüm kabul edilmez. Ayrıntılar mimari §3–4'tedir.

Partial unique index yalnızca aynı anda tek `running` job sağlar. Orkestrasyon, bir isteğin agent → build/publish zinciri tamamlanmadan sonraki agent işini başlatmaz; CLI rollback de bu zincirle çakışmaz.

Snapshot blob'ları Supabase Storage'da: `snapshots/{userId}/{snapshotId}/{path}`.

## 5. Yapım Sırası

### Faz 1 — Monorepo iskeleti

- pnpm + Turborepo kurulumu, `apps/`/`packages/` iskeleti, `packages/config-typescript`, `packages/config-eslint`
- Supabase projesi + migration'lar (§4'teki şema), lokal Supabase CLI dev ortamı
- `packages/shared-types`, `packages/db`
- Expo/EAS projesi oluşturma, tek bir update channel tanımlama, robot access token üretme (build-worker container'ının non-interactive kullanacağı)

### Faz 2 — Shell + EAS Update bağlantısı

- `apps/shell`: minimal Expo app — auth, standart `expo-updates` istemcisi (tek channel'a bağlı), floating istek/job durumu overlay'i, UserApp render error boundary, `<UserApp>` mount noktası
- `core/`: S0 seed (boş ama çalışan bir user-app, shell ile birlikte git'te versiyonlanır)
- Özel update sunucusu yazılmaz; binary EAS Update URL'sini ve `production` channel'ını kullanır. Channel'ın bağlı olduğu branch ayrıca doğrulanır.
- Fazın kabul kriteri: update destekli binary cihaz/simülatörde açılır; UserApp render hatasında fallback ve overlay erişilebilir kalır. Expo Go tek başına OTA/rollback kabul testi sayılmaz.
- Build worker'a geçmeden küçük bir ekran değişikliği elle yayınlanır; EAS CLI'dan önceki çalışan group republish edilip cihazda geri dönüş doğrulanır. Bu aşamada `apps/cli` sarmalayıcısı gerekmez.

### Faz 3 — Build worker

- Yerel uygulama ve cihaz kabulü tamamlandı: kalıcı S0, hosted kuyruk/Storage, Docker image/export, worker S0/hata/republish, EAS/DB uzlaştırması ve ikinci cold restart ile geri dönüş doğrulandı. [Kabul kaydı](docs/MORPH-V2-WORKER-ACCEPTANCE.md) esas alınır; Fly.io deploy yapılmadı.
- `apps/build-worker`: Docker image, `core/` git checkout, snapshot materialize, kilitli dependency install, native tespiti (autolinking), Metro/Expo export, channel'ın bağlı olduğu branch'e EAS Update ile non-interactive publish (kesin komut/environment seçilen SDK ve CLI sürümünde sabitlenir), dönen update group id'sini `builds.easUpdateGroupId`'ye yaz
- Postgres-tabanlı `jobs` kuyruğunun worker tarafı (`FOR UPDATE SKIP LOCKED` polling)
- Bu fazın kabul kriteri: update destekli binary kullanan gerçek bir cihaz/simülatörün publish edilen bundle'ı aldığını doğrulamak; ardından kasıtlı bozuk bir bundle publish edip `eas update:republish` ile önceki update group'a dönüldüğünde cihazın cold restart'ta düzgün bundle'a döndüğünü doğrulamak — Faz 2'de elle görülen kaçış yolu burada worker'ın yayınlarıyla tekrar kanıtlanır. Agent entegrasyonuna bu kabul kriteri geçilmeden başlanmaz.

### Faz 4 — Agent worker

- Önkoşul tamamlandı (yerel): runner/publisher credential ve filesystem ayrımı,
  snapshot aşamasında kapalı ağ, artifact yolu doğrulaması ve temiz EAS tooling.
  Kabul ve deployment sınırları: [RUNNER-ISOLATION.md](docs/RUNNER-ISOLATION.md).
- `packages/shell-api`: `FeatureProps`, storage/http/telemetry adapter sözleşmesi `.d.ts` olarak hazır. Eski S0 props sağlamaz; bu parent yalnızca local state kullanır. Adapter uygulaması yeni immutable shell/lockfile eşleşmesiyle devreye alınmalıdır.
- `apps/agent-worker`: SDK `0.3.316`, zorunlu auth modu, shell kaynaklarını içermeyen workspace ve scoped `list_dir`/`read_file`/`write_file` araçları eklendi. Built-in araçlar/settings kapalı; traversal, symlink/hardlink ve protected config kontrolleri var. Üç denemelik Sonnet → Sonnet → Opus onarımı yalnızca statik/compiler başarısızlığında işler.
- `packages/validation`: AST import/runtime deny-list'i, dosya/byte ve protected kaynak sınırı tamamlandı. Bu statik politika JS runtime sandbox'ı değildir; tüm üretilen kaynak yürütümü izole runner'da kalır.
- Yerel ilk kabul tamamlandı; [kanıt](docs/agent-snapshot-evidence.json). Tam snapshot kaynak/lock/manifest hash'leriyle create-only saklanır ve readback doğrulanır. Genel child Storage/DB kodu ve job consumer/backend zinciri eklendi; yerel regresyon geçti. Hosted migration ve gerçek yayınsız backend kabulü 2 Kasım'da açık kullanıcı onayıyla tamamlandı.

### Faz 5 — Backend API + uçtan uca akış

- `apps/backend-api`: authenticated intake ve owner-scoped request polling eklendi; worker validation-only modda child saklamayla, publish modunda publication/reconciliation sonunda terminal olur. Opt-in publish için atomik build handoff ve EAS yayını eklendi. Hosted/EAS kabulü geçti; [sınırlar](docs/AGENT-BACKEND.md).
- Agent → validation → persistence boyunca request açık tutulur; çakışan intake 409 ile yeniden denemeye bırakılır. Publish request terminali publication/reconciliation sonuna kadar açık tutulur.
- §4'teki index'e ek olarak agent → build/publish zinciri boyunca sonraki isteği beklet; base snapshot'ı EAS/DB eşlemesinden sabitle, eksik yayın kayıtlarını uzlaştır

### Faz 6 — Admin CLI

- `apps/cli`: snapshot/build listele, job durumu izle, rollback tetikle (`builds.easUpdateGroupId`'yi okuyup `eas update:republish` çağırır — rebuild yok)

### Faz 7 — Uçtan uca entegrasyon

- Gerçek cihaz/simülatör: istek → agent → build → publish → cihaz güncelleme akışının tamamını doğrula
- Faz 3'te doğrulanan bozuk-bundle/rollback senaryosunu, artık agent'ın ürettiği gerçek snapshot'larla tekrar doğrula

## 6. MVP'ye Özgü Basitleştirme: Tek Channel / EAS Update

Bu, kalıcı bir mimari karar **değil**, geçici bir kısayoldur ve şu varsayıma dayanır: MVP'de aynı anda yalnızca tek bir kullanıcı/test cihazı var, dolayısıyla "herkes aynı channel'daki son yayını görür" modeli hiçbir bilgi kaybına yol açmıyor.

**Bu varsayım bozulduğu an** (birden fazla kullanıcı, farklı snapshot'larda, eşzamanlı olarak var olduğunda) tek-channel modeli çöker — bir kullanıcının build'i diğerinin cihazına gider. O noktada per-user dağıtım (mimari §8'deki custom OTA sunucusu veya eşdeğer izolasyon) zorunlu hale gelir. Bunu yeniden değerlendirme tetikleyicisi olarak MVP sonrası backlog'a not düş: **"ikinci eşzamanlı test kullanıcısı eklenmeden önce custom per-user OTA'ya dön."**

Bu geçişte snapshot kaynakları, sabit build girdileri ve lockfile yaklaşımı korunur. Yayın/aktif sürüm/rollback veri modeli, yetkili manifest ve asset erişimi ile migration planı yeniden tasarlanır. `easUpdateGroupId` geçmişinden yeni yayın modeline geçiş gerekir; bu yalnızca `bundleManifestUrl` alanı eklemek veya publish komutunu değiştirmek değildir.

## 7. Karar Durumu

MVP kapsamı ve temel teknoloji kararları (pnpm+Turborepo, Supabase, Fly.io Docker worker'ları, MVP'de `eas update`/tek channel, Postgres-tabanlı job kuyruğu, Sonnet+Opus escalation, CLI-only admin) yukarıdaki fazlara işlendi. Faz 2 ve Faz 3 yerel worker kabulü tamamlandı. Faz 4'ün runner izolasyonu ve yayınsız yerel agent snapshot kabulü doğrulandı. Hosted snapshot/backend yayınsız job zinciri 2 Kasım'da tamamlandı. Mobil panel/canlı log ve publish zinciri de tamamlandı. Sırada fiziksel telefon kabulü ve sonraki ayrı kapsam olarak adapter uygulaması var; Fly.io yerleşimi ayrıca doğrulanacaktır.
