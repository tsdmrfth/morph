# Sprout — Uygulama Planı (MVP)

Bu doküman, [something-app-snapshot-mimarisi.md](something-app-snapshot-mimarisi.md)'deki mimariyi ve o mimari üzerine yapılan MVP-filtreli geri bildirimi (rollback = pointer flip, kullanıcı başına tek eşzamanlı iş, shell dosyalarının workspace'te fiziksel olarak bulunmaması, kaçış yolunun sunucu taraflı rollback olması) temel alan, kod yazmaya başlamak için somut bir yapım planıdır. MVP kapsamı dışına bırakılan konular (native watchdog, filo geneli rebuild, shell-api semver, vb.) tekrar edilmiyor — önceki geri bildirimdeki "Bilinçli olarak erteleniyor" tablosu geçerliliğini koruyor.

## 1. Teknoloji Kararları

| Alan | Karar | Gerekçe |
|---|---|---|
| Monorepo | pnpm workspaces + Turborepo | 2026 standardı; internal paketler derlenmeden plain TS olarak paylaşılır, Metro transform eder, Turborepo cache'ler. |
| DB / Auth / Storage | Supabase (Postgres + Auth + Storage + RLS) | Tek platform, en hızlı ayağa kalkış, RLS ile kullanıcı izolasyonu bedava geliyor. |
| Build execution | Kendi yönetilen Docker worker'ları (Fly.io Machines) | Native tooling (Expo export, dependency install, autolinking taraması) üzerinde tam kontrol. |
| OTA dağıtımı (MVP) | Custom updates-server YOK — `eas update` CLI, tek channel | MVP'de tek eşzamanlı kullanıcı/test cihazı var, per-user bundle ihtiyacı yok. `eas update`'in export/bundling adımı Expo'nun sunucusunda değil, build-worker'ın kendi container'ında çalışır — Expo'ya devredilen tek şey barındırma + manifest servis etme + rollback komutları. Bkz. §7 için MVP-sonrası geçiş notu. |
| Job queue | Postgres-tabanlı kuyruk (`jobs` tablosu + `FOR UPDATE SKIP LOCKED`) | Ek bir altyapı parçası (Redis) gerekmiyor — zaten kullandığımız Supabase Postgres'in üzerine kuruluyor. Kullanıcı başına tek eşzamanlı iş kısıtı, `running` durumu için partial unique index ile DB seviyesinde zorlanır (bkz. §4). |
| Coding agent | Claude Agent SDK — varsayılan Sonnet, ardışık self-repair başarısızlığında Opus'a yükselt | Maliyet/kalite dengesi; çoğu istek Sonnet ile çözülür. |
| Agent auth | Lokalde Claude Code CLI oturumu (Pro/Max subscription); deploy'da `ANTHROPIC_API_KEY` | Bkz. §3 — bu bir env-based soyutlama, kod değişikliği değil. |
| Admin/rollback arayüzü | CLI (`apps/cli`) | MVP'de tek kullanıcı sen olduğun için yeterli, en hızlı yazılan. |
| Native tespiti | Autolinking taraması (kurulum sonrası) | §6.2'deki mevcut yaklaşım MVP için yeterli; "binary'de linklenmiş modül manifesti" rafine edilmesi sonraya. |

## 2. Claude Agent SDK Kimlik Doğrulama Tasarımı

`agent-worker`, auth modunu env'den okur:

```
AGENT_AUTH_MODE=subscription   # lokal: Claude Code CLI oturumunu kullanır, ek maliyet yok
AGENT_AUTH_MODE=api_key        # deploy: ANTHROPIC_API_KEY ile Claude Platform üzerinden pay-as-you-go
```

**Kural:** `subscription` modu yalnızca lokalde, sen tek kullanıcıyken kullanılır. Backend deploy edilip gerçek bir istek başka bir kullanıcıdan geldiği an — beta olsa bile — `api_key` moduna geçilir. Bu hem rate limit hem kullanım şartları gereği. Faz 4'te bu soyutlamayı en baştan kur ki geçiş bir satırlık config değişikliği olsun.

## 3. Monorepo Yapısı

```
something-app/
├── apps/
│   ├── shell/              # Expo/RN app-shell: auth, standart expo-updates istemcisi
│   │                       #   (tek EAS channel'a bağlı), floating overlay, global
│   │                       #   error boundary, S0 seed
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
│   ├── shared-types/       # Snapshot, Build, Job, Manifest, Activation gibi ortak tipler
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

MVP'de OTA servis/rollback sorumluluğu EAS Update'in kendi channel/update-group mekanizmasında yaşıyor (bkz. §7 notu) — bu yüzden "kim aktif" bilgisini tutan ayrı bir `activations` tablosuna MVP'de gerek yok; EAS zaten source of truth. Bizim tablolarımız sadece kendi tarafımızdaki geçmişi (hangi snapshot hangi build'e, hangi build hangi EAS update group'una gitti) izlemek için var.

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

**Rollback artık şu:** `apps/cli`'den, geri dönülmek istenen `builds` satırındaki `easUpdateGroupId`'yi `eas update:republish` (veya eşdeğer channel rollback komutu) ile aynı channel'a yeniden yayınlamak. Kendi yazdığımız bir pointer-flip yok — EAS'in kendi test edilmiş rollback mekanizmasını kullanıyoruz.

Snapshot blob'ları Supabase Storage'da: `snapshots/{userId}/{snapshotId}/{path}`.

## 5. Yapım Sırası

### Faz 1 — Monorepo iskeleti

- pnpm + Turborepo kurulumu, `apps/`/`packages/` iskeleti, `packages/config-typescript`, `packages/config-eslint`
- Supabase projesi + migration'lar (§4'teki şema), lokal Supabase CLI dev ortamı
- `packages/shared-types`, `packages/db`
- Expo/EAS projesi oluşturma, tek bir update channel tanımlama, robot access token üretme (build-worker container'ının non-interactive kullanacağı)

### Faz 2 — Shell + EAS Update bağlantısı

- `apps/shell`: minimal Expo app — auth, standart `expo-updates` istemcisi (tek channel'a bağlı), floating overlay iskeleti, global error boundary, `<UserApp>` mount noktası
- `core/`: S0 seed (boş ama çalışan bir user-app, shell ile birlikte git'te versiyonlanır)
- Bu fazda özel bir sunucu yazılmıyor — `expo-updates` config'i doğrudan EAS'in standart channel'ına işaret ediyor.

### Faz 3 — Build worker

- `apps/build-worker`: Docker image, `core/` git checkout, snapshot materialize, kilitli dependency install, native tespiti (autolinking), Metro/Expo export, `eas update --branch <channel> --non-interactive` ile publish, dönen update group id'sini `builds.easUpdateGroupId`'ye yaz
- Postgres-tabanlı `jobs` kuyruğunun worker tarafı (`FOR UPDATE SKIP LOCKED` polling)
- Bu fazın kabul kriteri: gerçek bir Expo cihaz/simülatörün publish edilen bundle'ı aldığını doğrulamak; ardından kasıtlı bozuk bir bundle publish edip `eas update:republish` ile önceki update group'a dönüldüğünde cihazın cold restart'ta düzgün bundle'a döndüğünü doğrulamak — kaçış yolunun (rollback) gerçekten işlediğinin kanıtı budur, agent'a yatırım yapmadan önce burada görülmeli.

### Faz 4 — Agent worker

- `packages/shell-api`: `FeatureProps` tipi, storage/http/telemetry adapter sözleşmesi (agent'a `.d.ts` olarak verilir, kaynak kod olarak değil)
- `apps/agent-worker`: Claude Agent SDK entegrasyonu (§2'deki auth soyutlamasıyla), workspace materialization, scoped tool'lar (`list_dir`/`read_file`/`write_file`, `features/{userId}/*` ile sınırlı), sistem promptu/kontrat, self-repair loop (2-3 deneme, ardışık başarısızlıkta Opus'a yükselt)
- `packages/validation`: deny-list statik analiz, dosya sınırı kontrolü — shell dosyaları workspace'te fiziksel olarak hiç bulunmadığı için bu kontrol gerçekte "olması imkânsız" durumları yakalar, ekstra güvenlik katmanıdır

### Faz 5 — Backend API + uçtan uca akış

- `apps/backend-api`: istek intake, `agent-worker` → `build-worker` job zinciri, snapshot/build durumu polling endpoint'i
- Kullanıcı başına tek eşzamanlı iş, §4'teki `jobs_one_running_per_user` index'i ile zaten garanti — backend-api sadece job'ı queued olarak ekler

### Faz 6 — Admin CLI

- `apps/cli`: snapshot/build listele, job durumu izle, rollback tetikle (`builds.easUpdateGroupId`'yi okuyup `eas update:republish` çağırır — rebuild yok)

### Faz 7 — Uçtan uca entegrasyon

- Gerçek cihaz/simülatör: istek → agent → build → publish → cihaz güncelleme akışının tamamını doğrula
- Faz 3'te doğrulanan bozuk-bundle/rollback senaryosunu, artık agent'ın ürettiği gerçek snapshot'larla tekrar doğrula

## 6. MVP'ye Özgü Basitleştirme: Tek Channel / EAS Update

Bu, kalıcı bir mimari karar **değil**, geçici bir kısayoldur ve şu varsayıma dayanır: MVP'de aynı anda yalnızca tek bir kullanıcı/test cihazı var, dolayısıyla "herkes aynı channel'daki son yayını görür" modeli hiçbir bilgi kaybına yol açmıyor.

**Bu varsayım bozulduğu an** (birden fazla kullanıcı, farklı snapshot'larda, eşzamanlı olarak var olduğunda) tek-channel modeli çöker — bir kullanıcının build'i diğerinin cihazına gider. O noktada per-user dağıtım (orijinal `something-app-snapshot-mimarisi.md`'deki custom OTA sunucusu, ya da eşdeğeri) zorunlu hale gelir. Bunu yeniden değerlendirme tetikleyicisi olarak MVP sonrası backlog'a not düş: **"ikinci eşzamanlı test kullanıcısı eklenmeden önce custom per-user OTA'ya dön."**

Bu geçişte değişmeyecek olan: `app_snapshots`/`builds` şeması, `build-worker`'ın export/native-tespit/lockfile mantığı — hepsi aynen kalır. Değişecek olan sadece son adım: `eas update` çağrısı yerine, `builds`'e `easUpdateGroupId` yerine `bundleManifestUrl` yazan ve kendi manifest'ini serve eden bir `apps/updates-server`'ın geri gelmesi.

## 7. Karar Durumu

Açık karar kalmadı. Tüm kararlar (pnpm+Turborepo, Supabase, Fly.io Docker worker'ları, MVP'de `eas update`/tek channel, Postgres-tabanlı job kuyruğu, Sonnet+Opus escalation, CLI-only admin) yukarıdaki fazlara işlendi. Kod yazmaya Faz 1'den başlanabilir.
