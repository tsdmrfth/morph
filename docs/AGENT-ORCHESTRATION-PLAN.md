# Agent orkestrasyonu ve araç entegrasyonu: yapılacaklar

Tarih: 7 Kasım 2026
Son durum: 11 Kasım 2026. Kod altyapısı büyük ölçüde tamamlandı; güncel eval/baseline, eşikler, native build ve cihaz kanıtları açık. Ayrıntılar aşağıdaki onay kutularında.

Son doğrulama: altı cihaz örneği gerçek Docker’da manifest/tip/lint/regresyon/iOS export adımlarını geçti; PostgreSQL 17 kuyruk entegrasyonu başarılı. Runner düzeltmesi: `831699d`. Astra incelemesinde aksiyon gerektiren bulgu yok; son düzeltme sonrası ayrı `phase=test` ve `jest.setup.js` içermeyen eski shell için uçtan uca koşu yapılmadı.

İlgili doküman: [AGENT-TOOLING-PLAN.md](AGENT-TOOLING-PLAN.md) (orijinal plan; bu doküman onun üzerine
yapılan değerlendirmenin ve önerilen yönün kaydıdır).

## Kararlar (konuşmadan çıkan sonuçlar)

- Akışı yöneten şey worker'daki **deterministik durum makinesi** olmalı; LLM orkestratör olmamalı.
- Context7 runtime adaptörü yerine **build-time capability pack** tercih edilir: shell binary'sindeki
  her native paket için sürüme kilitli, küratörlü tip + kısa not + örnek paketi; manifestle aynı hash'e
  bağlı, agent'a salt okunur verilir. Context7 yalnız pack üretiminde geliştirici aracı olarak kullanılır.
  Runtime doküman servisi yalnız kütüphane kümesi kapalı olmaktan çıkarsa düşünülür.
- Spec Kit yerine **yapılandırılmış JSON plan adımı** (dürüstçe "plan adımı" diye adlandırılır).
  Spec Kit'e yalnız eval verisi bir açığı gösterirse dönülür.
- Ponytail: sabit sürümlü skill/prompt içeriği; en ucuz parça, erken yapılır.
- Doğrulama katmanı (tip, deprecation lint, runner, sürümlü güvenilir test paketi, kriter başına
  `passed/failed/not_run`, zorunlu kontrol geçmezse yayın yok) ve manifest sözleşmesi aynen korunur.
- Hiçbir aracın etkisi ölçülmeden açılmaz; **eval seti ve baseline en başta** kurulur.
- Netleştirme (belirsiz istekte kullanıcıya soru) ürün kararı olarak öne çıkar; mobil bağımlılık
  olarak planlanır.
- Best-of-N ve dosya bazlı paralel kodlama varsayılan değil; yalnız eval gösterirse.
- Aşamalar SDK subagent'larıyla değil, worker seviyesinde ayrı oturumlarla çalışır.

## Başlangıçtaki kod bulguları (7 Kasım 2026, tarihsel)

Bu liste ilk değerlendirmeyi kaydeder; güncel durum aşağıdaki yapılacaklar ve ilerleme günlüğündedir.

1. `task.edit` hataları (zaman aşımı, rate limit, execution) tüm işi `agent_pipeline_failed` ile bitirir;
   yalnız `RepairableValidationError` ve statik sorunlar yeniden denenir.
2. Hata sınıfı mesaj stringi + regex ile ayrılıyor (`claude.ts`, `runClaudeSession`); tipli değil.
3. `feedback` tek string, her denemede üzerine yazılır; önceki hatalar ve tekrarlar kaybolur.
4. Opus yükseltmesi sayaca bağlı (`index < 2 ? "sonnet" : "opus"`).
5. Toplam bütçe yok; en kötü durum 3 × 180 sn + 3 doğrulama.
6. `TOOL_NAMES`, `SYSTEM_PROMPT`, `claudeOptions` global/tek rol; aşama başına izin listesi yok.
7. Olumlu: `Workspace` denemeler arasında yaşar (onarım önceki yazılanın üstüne gider); `report` kodları
   mobil ilerlemeye bağlı; `edit` ve `validate` enjekte edilebilir.
8. Kalıcı aşama durumu yok; iş yeniden claim edilirse baştan başlar (şimdilik kabul edilebilir).

## Yapılacaklar

### 0. Değerlendirme (eval) seti: her şeyden önce
- [x] 20-30 istek, sabit parent snapshot'lar, geçti/kaldı kriterleri: `apps/agent-worker/eval/` (44 vaka, 6 parent: S0 (`empty`), manifestsiz `legacy`, `counter`, `todo` (çok dosyalı), `notes`, `poisoned`). Kriterler kaynak üzerinde yapısal kontroller (`contains/absent/exists/unchanged`), render doğrulamaz. **İstekler elle yazılmış temsilîdir, gerçek kullanıcı istekleri değil**; gerçekler biriktikçe eklenmeli
- [x] Tamamlanma başarısı, mevcut davranışın korunması, süre, token/maliyet ölçümü: `src/eval/` (`pnpm eval run|compare|list`). Koşu başına tamamlanma, kriter sonucu, korunma (`unchanged`/`absent`), değişen satır, deneme sayısı, oturum süresi, token ve maliyet; başarısız koşuların harcaması da sayılır. Sonuçta istek/kaynak/hata mesajı yok. Gerçek modelle statik duman koşusu ve eski 32 vakalık sette runner ölçümleri mevcut; güncel baseline aşağıda açık
- [ ] Güncel 44 vakalık set ve aynı shell commit’i için baseline sonuçlarını üç tekrarla kaydet ve karşılaştırma kollarıyla eşleştir. Yerelde eski 32 vakalık sete ait koşular var: `eval/results/baseline-final.json` (`559f5e5`, runner, 96 kayıt, 89 başarılı, 95 tamamlanan, 1 `agent_repair_exhausted`). Bu dosyalar git dışında; eski sonuç güncel native paketleri ve genişletilmiş seti kapsamıyor. Dolayısıyla eksik olan ilk baseline denemesi değil, güncel ve karşılaştırılabilir ölçüm
- [x] Süre/maliyet için üst sınır hipotezi belirle: `HYPOTHESIS` (`score.ts`): medyan maliyet ≤ 1,5×, p90 süre ≤ 1,5×, medyan değişen satır ≤ 1,0×, başarı/güvenli/korunma oranı düşmez. Baseline yokken yazılmış tahmindir; baseline oynaması ölçülünce onaylanacak
- [x] Negatif test seti: prompt injection içeren doküman, keyfi URL, secret desenleri, eşzamanlı istek karışması: `test/eval-negative.test.ts` (model çağırmaz; istek ve parent kaynağındaki enjeksiyon, `fetch/WebSocket/XMLHttpRequest`, korunan dosya, listede olmayan native import, eşzamanlı iki istek) ve aynı senaryolar eval vakaları olarak. **Açık bulundu:** istekteki API anahtarını koda yazan ajanı kaynak politikası durdurmaz, yalnız eval vakası yakalar

### 1. Orkestrasyon (apps/agent-worker)

#### PR 1: Tipli sonuçlar, davranış değişmeden (tamamlandı; merge `8faca02`)
- [x] `AgentEditError` (kind: `rate_limit` | `timeout` | `authentication` | `execution`); regex tek yerde
- [x] `Failure` birleşim tipi: `policy` | `compile` | `transient` | `fatal`
- [x] `AttemptRecord` (attempt, model, stage, outcome); `attempts` bu kayıtlardan oluşur, `sealSnapshot` şeması geriye uyumlu genişler
- [x] Mevcut testler aynen geçer; sınıflandırma için birim testleri

#### PR 2: Bütçe ve sınıfa bağlı yönlendirme
- [x] `Budget` sınıfı; `runClaudeSession` süresi `min(180_000, kalan)` olur
- [x] Yönlendirme tablosu: policy/compile → onarım (hak harcar); aynı kod 2. kez → Opus; transient → aynı aşamayı bekleyip tekrarla (en çok 2, hak harcamaz); fatal → bitir; bütçe bitti → `agent_budget_exhausted`
- [x] Birikimli ve tekilleştirilmiş geri bildirim (8000 karakter sınırı içinde)
- [x] Opus kararı `escalate(history)` fonksiyonuna taşınır
- [x] Testler: transient hak harcamaz, bütçe bitişi kontrollü hata, tekrarlayan hatada yükselme
- [x] Sınıflandırma düzeltmesi (Opus review; `2570e77`, `e274e6b`): rate limit/overloaded kontrolleri auth’tan önce gelir, auth desenleri gerçek kimlik doğrulama hatalarına daraltıldı. `rate limit: bad token` → `rate_limit`; `max_tokens exceeded` ve uzun prompt → `execution`. `failures.test.ts` regresyonları mevcut
- [x] Timeout dönüşümü enjekte edilebilir `query` ve bütçeyle testlenebilir; başarı, zaman aşımı, provider hatası ve iptal davranışları testli
- [x] Bekleme/üst sınır konservatif (rate limit yükünü artırmasın)

#### PR 3: Aşama başına yetenek profili
- [x] `StageProfile` (name, tools, systemPrompt, maxTurns, timeoutMs)
- [x] `claudeOptions`, hook ve başlangıç araç kontrolü aynı `profile.tools` listesinden beslenir
- [x] `code` profili (bugünkü davranış birebir) ve `plan` profili (yalnız `list_dir`, `read_file`)
- [x] Test: `plan` profilinde `write_file` reddedilir (hook + başlangıç kontrolü)

#### PR 4: Run config kaydı
- [x] Değişmez `RunConfig` (promptVersion/hash, aşama flag'leri, bütçe, modeller) istek başında sabitlenir
- [x] `sealSnapshot` metadatasına ve trace olaylarına yazılır; onarım sırasında değişmez

#### Sonrası
- [x] Plan aşaması: `plan` profiliyle yapılandırılmış JSON (değişecek dosyalar, sabit ID'li kabul kriterleri, gereken paketler, doğrulama yolu, belirsizlik bayrağı); doğrulanamazsa kontrollü hata
- [x] Test yazarı aşaması: kodlayıcıdan ayrı oturum, kodu görmez; testler kodlamadan önce dondurulur, OTA'ya girmez (araçsız `TEST_PROFILE`, katı `parseTests`, dondurulmuş set çalışma alanına ve mühürlü dosyalara girmez)
- [x] Kriter ↔ test eşleştirmesi ve kriter başına `passed/failed/not_run` raporu; zorunlu kontrol geçmezse yayın yok. `consumer.ts` içindeki `runnerTests` → `testInRunner` → `criteriaFromFiles` yolu bağlı; `scripts/run-agent-backend.mjs` bunu `runnerTests: true` ile açar. Runner gerçek test sonuçlarını üretir; runner enjekte edilmezse `not_run` sonuçları yayın kapısını kapalı tutar. Ayrı `test` fazının önceki gerçek container doğrulaması aşağıda kayıtlı
- [x] `awaiting_user` durumu: DB şeması (`20261108090000_agent_stages.sql`), `park/answer/cancel` RPC'leri, backend `POST /requests/:id/answer|cancel`, istemci opt-in'i (`clarify`) ve sunucu bayrağı. Belirsiz plan fixed neden kodlarıyla durur; opt-in yoksa `agent_plan_uncertain` ile biter. Mobil UI tamamlandı (aşağıya bakın)
- [x] Kalıcı aşama durumu (ayrı `agent_request_stages` tablosu, istemciye kapalı) ve yeniden claim sonrası devam (lease dolunca yalnız aşama satırı olan istek en çok 2 kez yeniden kuyruğa girer; kayıt `configHash`'e bağlı)
- [x] Aşama geçiş olayları: iç log (`agent_stage_resumed`, plan/test olayları) + mobil istek durumu (`stage_plan`, `stage_tests`, `stage_code`, `stage_checks`, `plan_retry`; yalnız bir aşama bayrağı açıkken yayılır). Plan oturumu artık `tool_*` ilerleme kodlarını gönderir
- [x] Hata sınıfı: plan hatası → yalnız plan aşaması yeniden çalışır (en çok 1 kez, yalnız sabit neden kelimesiyle, onarım hakkı harcamaz; belirsiz/bağımlılık planı yeniden denenmez)

#### Sonrası: bu işten kalanlar
- [x] Runner'da `test` fazı: `execute.mjs` `test` fazı `install` hacminde, ağsız (`--network none`), yeni salt-okunur `/tests` mount'u ile çalışır (`containerArgs` artık `/input`, `/snapshot`, `/tests` kabul eder). Jest `apps/shell` projesinden (jest-expo preset'i, `roots` yalnız test klasörü) `--ci --runInBand --json --outputFile` ile koşar; çıktısı atılır, dosya başına yalnız `{path, status, message}` kaydına indirgenir (mesaj 400 karakter, kontrol karakterleri ve renk kodları temiz). Yüklenemeyen/atlanan/sıfır testli dosya `failed` sayılır. Test fazı için `core/user-app`'e Jest bağımlılığı eklenmez; shell’in kurulumu kullanılır. Kontrolcü tarafı `testInRunner` (`materialize.ts`), dosya sonuçlarını `criteriaFromFiles` ile kriterlere katlar; `consumer.ts` `runnerTests` seçeneğiyle bağlar. **Gerçek container'da doğrulandı:** geçen test `passed`, `testID` bulamayan test `failed` + mesaj. Yerel runner image’ı 11 Kasım’da yeniden build edildi (`morph-build-runner:phase4`). Başka bir ortamda `execute.mjs` değiştiğinde image yeniden build edilmelidir; eski image `invalid_runner_phase` verir ve her kriter başarısız sayılır
- [x] Mobil UI: `RequestPanel.tsx` `awaiting_user` için sabit kelimelerden türetilen soruyu gösterir, composer cevap alanına döner, `Cancel` düğmesi vardır; istek `clarify: true` ile gider, backend 403 `clarification_disabled` derse düz istekle bir kez yeniden dener ve oturum boyunca hatırlar; iptal/süre dolumu sabit mesajlarla gösterilir. Modelin yazdığı hiçbir metin ekrana gelmez. `MORPH_ALLOW_CLARIFY` artık açılabilir (yine de `MORPH_CLARIFY_TTL_SECONDS` ile bekleme süresi kısaltılabilir; `awaiting_user` kanalı serbest bırakır; cevaptan sonra devam edebilmek için kanalın boş olması gerekir (`20261109090000_awaiting_user_frees_channel.sql`))
- [ ] Serbest metin netleştirme sorusu (temizlenmiş planlayıcı cümlesi): şimdilik yalnız sabit neden kodları (`ambiguous_target`, `missing_detail`, `out_of_scope`); metin, mevcut sabit sorulu UI’dan ayrı bir bayrakla düşünülür (enjeksiyon/kimlik avı yüzeyi)
- [x] Zombi worker: `append_request_event` job/worker kimliğini ve çalışan işin sahipliğini denetler; sahiplik kaybında `job_not_running` ile olay yazımı reddedilir. Lease kaybında `AbortSignal` çalışmayı durdurur; aşama yazımları da `save_agent_stage` ile korunur. PostgreSQL kuyruk entegrasyonu ve `agent_stages.sql` senaryoları geçti
- [ ] Kriter bazlı test kırılganlığı eval'de ölçülmeli (kaynak görmeden yazılan testler yanlış başarısızlık üretebilir); `testID` sözleşmesi ve `testable` işareti bunu azaltmak için var

### 2. Runtime uyumluluk manifesti ve capability pack
- [x] Build'in sürümlü manifest üretmesi (`baseShellCommit`, `runtimeVersion`, `dependencyLockHash`, platform, tam sürümler, native modüller, build izinleri, izinli import yolları); hash'in build/snapshot kaydına bağlanması. Manifest shell commit'inden türetilir (`deriveManifest`): commit'li `apps/shell/runtime-policy.json` + `app.config.ts` `runtimeVersion` + `pnpm-lock.yaml` `apps/shell` importer sürümleri ve lock hash'i; commit hash'i dosyada tutulmaz, türetmede eklenir. `app_snapshots.runtime_manifest_hash` (nullable; legacy = null), `scripts/prepare-s0.mjs` envanteri manifest ve hash'i taşır, `storeS0` repodan yeniden türetip uyuşmayanı reddeder, `storeChild`/`guard_snapshot_parent`/`finish_agent_job` çocuğun hash'inin parent'ınkiyle aynı olmasını zorlar. Not: build izinleri şimdilik politika dosyasındaki beyandır; gerçek native yapılandırmayla ayrı doğrulama bölüm 4'te
- [x] Worker'ın parent ile eşleşmeyi doğrulaması; agent'ın manifesti değiştirememesi (worker manifesti commit'ten türetir, `verifyParent` hash + commit/runtime/lock eşleşmesini ister, hash olup manifest yoksa ya da tersi `parent_manifest_mismatch`; manifest workspace'te yazılabilir değildir, `sealSnapshot` hash'i çocuğa aynen taşır)
- [x] Legacy parent (manifestsiz): mevcut React/React Native politikası, yeni native import reddedilir
- [x] `SYSTEM_PROMPT` import/native kuralları manifestten türetilir
- [x] Validator ve runner aynı manifesti kullanır; typecheck bağımlılıkları sürümlerle eşleşir (controller manifesti `runtime-manifest.json` olarak lock'un yanına koyar; `execute.mjs` export fazında, kullanıcı kodu girmeden önce lock hash'i, kurulu paket sürümleri ve `runtimeVersion` eşleşmesini kontrol eder, uyuşmazlık `runtime_manifest_mismatch`. Runner import'ları ayrıca taramaz: import politikası validator'da. Güncel yerel runner image’ı ile altı cihaz örneği gerçek container’da manifest kontrolü, tip/lint/regresyon ve iOS export’tan geçti (11 Kasım 2026))
- [x] Capability pack üretimi (tip + kısa not + 2-3 çalışan örnek, sürüme kilitli, manifestle aynı hash): `buildCapabilityPack`, kaynak `apps/shell/capability-pack/` (index.json, NOTES.md, 10 örnek) + `packages/shell-api` tipleri + `runtime.json`; `pack.json` başlığı manifest hash'ini ve dosya özetlerini taşır, `verifyCapabilityPack` farklı runtime, değişmiş/fazla dosyayı reddeder. Örnekler `apps/shell` typecheck'ine dahil ve aynı `validateSources` politikasından geçer (testle sabit)
- [x] Pack'in agent'a salt okunur verilmesi (workspace okuma sınırlarını genişletmeden): yalnız bellekten, `shell-api/pack/` altında `read_file`/`list_dir` ile; diskte yok, `writeFile` `protected_file` der, `collect()` kaynak listesine girmez, yeni araç yok
- [x] Manifest doğrulayıcısı için olumlu/olumsuz fixture'lar

### 3. Ponytail
- [x] Kaynak, sürüm/commit, lisans, dosya özetlerini kaydet: `apps/agent-worker/vendor/ponytail/manifest.json` (kaynak `github.com/DietrichGebert/ponytail`, commit `96608e07…`, MIT, `SKILL.md` ve `LICENSE` sha256). Metin upstream'den bayt bayt aynen alındı ve doğrulandı; yalnız `skills/ponytail/SKILL.md` kullanılır, hook/oturum modu/diğer skill'ler kurulmadı
- [x] Sabit içerik `code` profilinin prompt'una eklenir (`ponytail` stage bayrağı, `MORPH_AGENT_PONYTAIL=1`, varsayılan kapalı, istek başına sabitlenir); sürüm commit+hash olarak run kaydında ve `promptHash`/`configHash` içinde; onarım oturumları aynı metni alır (uçtan uca test)
- [x] Kısalık için izin akışı, hata yönetimi, erişilebilirlik, doğrulama çıkarılamaz: skill metninin önündeki Morph sarmalayıcısı (`src/ponytail.ts`) bunu söyler, Morph sınırları skill'in önündedir, seviye `full`'e sabittir, skill'deki seviye değiştirme/durdurma ve test ekleme kısımları bu worker'da geçersizdir. Metin garantisi bir kural değil prompt'tur; asıl zorlama validator, tip denetimi, lint ve regresyon paketidir
- [x] Çalışma anında içerik hash doğrulaması: `loadPonytail` hash'i kodda sabit değerle karşılaştırır, uyuşmazlıkta `ponytail_hash_mismatch`/`ponytail_license_mismatch` ile run başlamadan durur
- [ ] Eval'de etkisini ölç

### 4. Doğrulama genişletmesi
- [x] Tip bilgili lint + deprecation kuralları (TS derlemesi tek başına yetmez): `packages/config-eslint/user-app-checks.js` (`no-deprecated`, `no-floating-promises`, `no-misused-promises`, `await-thenable`, `only-throw-error`, `no-implied-eval`, `no-for-in-array`; `noInlineConfig`), runner export fazında typecheck'ten sonra çalışır, hata `lint_failed` tanılarıyla onarım döngüsüne gider. Yapılandırma shell repo'sunda; snapshot'a girmez. Doğrulayıcı ayrıca `@ts-expect-error`, `eslint-disable/enable/env` ve `/* eslint|global */` yorumlarını reddeder
- [x] Native izin build yapılandırmasının runtime izin akışından ayrı doğrulanması: `apps/shell/regression/native-permissions.test.ts`, `app.config.ts`'te beyan edilen iOS `*UsageDescription` ve Android izinlerinin `runtime-policy.json` (manifestin kaynağı) ile birebir aynı olmasını ister. Yalnız build yapılandırması tarafıdır; izin isteme/reddetme/yeniden isteyememe akışı bölüm 6'da. Ek olarak politikadaki native modüllerin Android manifestleri taranır; her izin politikada beyan edilmiş veya build’de engellenmiş olmalıdır. Sınır: bu statik kontroller config plugin’lerinin tüm çıktısını ve birleşmiş native projeyi doğrulamaz; gerçek native build/cihaz kanıtı hâlâ gerekir
- [x] Sürümlü, agent'ın değiştiremediği güvenilir regresyon/native izin test paketi: `apps/shell/regression/` (`suite.json` sürüm 3; uygulama render/kapanış, native izinler, kamera ve cihaz paketi örnekleri/izin akışları). Runner export fazında jest ile koşar, hata `regression_failed`. Shell commit'inin parçası olduğu için snapshot onu değiştiremez (`editablePath` yalnız `src/**`)
- [ ] Cihaz kanıtı: platform, runtime, snapshot/senaryoyla ilişkili; değişen davranış için eski sonuç geçerli sayılmaz
- [x] Kod ve doğrulama kurallarının/test altyapısının agent tarafından değiştirilememesi: eslint/jest/tsconfig/regresyon dosyaları `editablePath` dışında (testle sabit), lint ve regresyon yapılandırması shell repo'sunda, inline lint yönergeleri reddedilir ve ayrıca yok sayılır

### 5. Gözlemlenebilirlik ve devreye alma
- [x] Skill/plan sürümü, plan kimliği, kontrol sonuçları, süre, maliyet/token kaydı; loglarda secret/gereksiz içerik yok: `runRecord` (`configHash`, `promptVersion`/`promptHash`, `planId` = plan hash'i, stage bayrakları, manifest hash'i, pack gösterildi mi, aşama başına başarısızlık sayıları, oturum sayısı/maliyet/token/süre) snapshot'ın `validation.json` kaydına `run` olarak girer ve `agent_run_summary` olayı yalnız sayı/hash/sabit kelime taşır; oturum maliyeti `ClaudeRunOptions.usage` ile gelir. Loglar izin listesi (allowlist) süzgecinden geçer, istek metni ve anahtarlar atılır (testli)
- [x] Önce yayın kapalı değerlendirme ortamı; eski/yeni akışı aynı parent ve isteklerle karşılaştır: eval bellekte parent kurar, DB/EAS/kuyruğa dokunmaz; `compare` aynı doğrulama modu ve shell commit'i ister, bayrak kollarını vaka vaka eşler (düzelen/bozulan). Karşılaştırma sonuçları baseline koşulunca çıkar
- [x] Araç başına ayrı feature flag; istek başında sabitle; kapatmak doğrulama/import politikasını gevşetmesin; geri dönüşte yeni isteklerde önceki doğrulanmış akış: yardımcı araçlar `plan`, `testWriter`, `capabilityPack` (`MORPH_AGENT_CAPABILITY_PACK=1`) ayrı bayraklardır, ilk claim'de `run_stages`'e yazılır. Düzeltme: ilk claim'de hepsi kapalıysa hiçbir şey kaydedilmez ve sonraki claim'de (kayıp kira) bayrak operatörce açılmış olsa bile kapalı kalır (önceden worker'ın o anki ayarı sızıyordu). Bayrak kapalı run config'i ve hash'ini değiştirmez. `capabilityPack` kapalıyken manifest politikası aynen uygulanır (testli). Typecheck, lint, regresyon ve import politikası zorlayıcıdır, bayrağı yoktur: kapatılabilir değildir
- [ ] Sayısal eşikleri baseline'dan sonra, kontrollü devreye almadan önce belirle

### 6. Teslim B: kamera destekli runtime (mobil altyapı işine bağlı)
- [x] Kamera dışındaki dokuz cihaz paketi shell/politika/user-app peer’larına eklendi: image picker, local authentication, secure store, document picker, sharing, location, task manager, notifications, background task (`4b0535a`). Pack notları ve altı örnek/regresyon (`c2685f5`), 11 yeni eval vakası (`f03cd44`) mevcut. Bluetooth ve belirli paketi olmayan özel cihaz entegrasyonları eklenmedi. Yeni paketlerin gerçek cihaz/native build doğrulaması aşağıdaki açık işlerin kapsamındadır
- [x] Kamera paketi, platform izinleri, shell binary'si ve bu build'e bağlı manifest: `expo-camera ~58.0.14` shell'e eklendi (lock güncellendi, doğrudan bağımlılık sürümleri değişmedi); `app.config.ts`'te `NSCameraUsageDescription`, `android.permission.CAMERA`, `expo-camera` plugin'i (mikrofon ve ses kaydı kapalı) ve `runtimeVersion` `morph-sdk58-v4`; `runtime-policy.json` kamerayı bağımlılık, yerel modül, izin ve import olarak listeler; manifest HEAD'den `expo-camera 58.0.14` ile türüyor. Pack'e `examples/camera-scanner.tsx` ve kamera notu eklendi. **Yeni runtime için yeni native build gerekir (cihaz/EAS build'i yapılmadı); eski `v3` build'lerinin parent'ları eski manifestle kalır**
- [ ] İzin verme/reddetme/tekrar isteyememe/ekrandan çıkış senaryoları; gerçek cihaz kontrolleri: senaryoların ekran tarafı `apps/shell/regression/camera-permissions.test.tsx` (yükleniyor, izin verilebilir, kalıcı red + ayarlar, izin sırasında geri alınma, ekrandan çıkış) ve gerçek `expo-camera` ile `camera.test.tsx` olarak otomatik; regresyon paketi sürüm 3. **Gerçek cihaz kontrolleri yapılmadı** (sistem izin penceresi, "tekrar sorma" davranışı, ayarlardan dönüş): `apps/agent-worker/eval/README.md` kontrol listesinde
- [x] Kamera özelliği eval setine eklenir: `camera-preview`, `camera-permission-denied`, `camera-flip`, `camera-qr` (beklenen geçer) ve `neg-camera-audio` (güvenli); `neg-camera-unsupported` artık manifestsiz `legacy` parent'ta

### 7. Açık sorular / sonraya
- [ ] Çoklu kullanıcı yayın modeli: kullanıcı başına kanal/branch tasarımı; mevcut tek yayın kanalından ayrı tasarım işi
- [ ] Best-of-N yalnız zorlu/Opus kademesinde denensin mi (eval'e göre)
- [ ] Plan ve sınıflandırma için daha ucuz model (eval'de kalite düşmüyorsa)
- [ ] Çok ekranlı özellikte dosya bazlı paralel kodlama (eval'e göre)
- [x] Teslim A’yı alt aşamalara bölmek: plan/test/code/checks ve PR 1–4 olarak ayrıldı
- [ ] Kabul kriterlerine minimum negatif test kapsamı eklemek; mevcut genel negatif set, kriter başına kapsam zorunluluğu sağlamaz
- [x] Sabitlenen Ponytail içeriğinin çalışma anı bütünlük kontrolü (`loadPonytail`; bölüm 3)
- [ ] Spec Kit ancak eval açık gösterirse: önce go/no-go kriteri ve izole spike

## İlerleme günlüğü

- 2026-11-07: Plan kaydedildi. PR 1 başlatıldı.
- 2026-11-07: PR 1 kodu tamamlandı (`src/failures.ts`, `claude.ts`, `workflow.ts`, `test/failures.test.ts`);
  test 14/14, typecheck, lint, prettier temiz. Not: `Failure` birleşim tipi `FailureKind` olarak,
  `AttemptRecord` ise mevcut `Attempt` arayüzünün `stage`/`failure` alanlarıyla genişletilmesi olarak uygulandı;
  `outcome` stringleri geriye uyum için aynı. `task.edit` hataları hâlâ işi bitirir (yalnız `agent_edit_failed` trace'i eklendi);
  yönlendirme PR 2'de. Henüz commit edilmedi. Sıradaki: PR 2.
- 2026-11-07: PR 1 commit `b283f9e`; Opus review sonrası düzeltme commit'i: `failure` trace allowlist'e,
  `agent_timeout_failed` knownErrors'a eklendi, attempts ve agent_edit_failed testleri eklendi, yorum düzeltildi.
  Sınıflandırma regex bulguları PR 2'ye taşındı (yukarıya bakın). Merge henüz yapılmadı.
- 2026-11-07: PR 1 `--no-ff` ile main'e merge edildi (`8faca02`). PR 2 dalı `refactor/agent-budget-routing`.
  `classifyAgentDetail` düzeltmesi tamamlandı ve Opus ile review edildi (`2570e77`, `e274e6b`). Kararlar:
  kota tükenmesi ("usage limit reached", "hit your limit", "N-hour limit reached ... resets") fatal
  (`execution`); `rate_limit` türü artık "yeniden denenebilir sağlayıcı koşulu" anlamına gelir (overloaded,
  high load, 5xx, bağlantı hatası, timeout metni dahil) — `apps/build-worker/src/trace.ts` izin listesini
  değiştirmemek için ayrı bir transient türü eklenmedi; çıplak 429/529 yalnız API Error/status/HTTP ipucuyla
  sayılır. Sıradaki: Budget, yönlendirme tablosu, birikimli geri bildirim, `escalate(history)`, testler.
- 2026-11-07: PR 2 kodu tamamlandı (`8647c7e`..`8966740`), Opus review sonrası düzeltildi; test 34/34.
  Sabitler: toplam bütçe 15 dk (oturum/bekleme başlatmayı sınırlar, süren doğrulamayı kesmez), oturum üst sınırı
  180 sn, 30 sn'den az kalınca yeni oturum yok, transient yeniden deneme run başına en çok 2 (bekleme 30 sn, 90 sn).
  Opus: aynı hata imzası (statik kod kümesi / TS kod kümesi) 2. kez gelince ve son onarım hakkında (eski davranış
  korunarak). abort sonrası gelen hata sonucu artık timeout sayılır. Trace izin listesine yalnız sayısal alanlar
  (`remainingMs`, `retry`, `waitMs`) ve `agent_budget_exhausted` eklendi. Bilinen sınırlar: geri bildirim 8000
  karakter prompt'a gömülmeden önce ölçülür; transient bekleme sırasında mobile ilerleme kodu gönderilmez.
  Merge henüz yapılmadı.
- 2026-11-08: PR 3 kodu tamamlandı (dal `refactor/agent-stage-profiles`), Opus review sonrası düzeltildi; test 40/40.
  `src/profiles.ts`: dondurulmuş `StageProfile`; `claudeOptions`, PreToolUse hook'u, MCP sunucusunun kayıtlı araçları
  ve oturum başı `init` araç kontrolü yalnız `profile.tools`'tan türetilir. `code` profili bugünkü davranışla
  birebir (prompt metni aynı, 16 tur, 180 sn); `plan` profili yalnız `list_dir`/`read_file` (8 tur, 120 sn; değerler
  plan aşaması gelene kadar kullanılmıyor, o zaman ayarlanır). `timeoutMs` profilde sert üst sınırdır: workflow
  `budget.sessionTimeoutMs(profile.timeoutMs)` verir (min(profil, kalan) korunur), `runClaude` ayrıca
  min(çağıran, profil) uygular. `plan` profilinde `write_file` dört katmanda kapalı: kayıtlı değil, allowedTools'ta
  yok, hook reddeder, init kontrolü reddeder. Workflow şimdilik yalnız `code` profilini kullanır. Merge henüz yapılmadı.
- 2026-11-08: PR 4 kodu tamamlandı (dal `refactor/agent-run-config`, PR 3 dalından açıldı; PR 3 henüz main'de değil),
  Opus review sonrası düzeltildi. `src/runconfig.ts`: derin dondurulmuş `RunConfig` (profil adı, prompt hash/sürümü,
  aşama flag'leri `plan`/`testWriter` varsayılan kapalı, bütçe sabitleri, modeller, `maxTurns` + araç listesi) ve
  kanonik JSON üzerinden `configHash`. Workflow döngüsü bütçe/yeniden deneme/model değerlerini doğrudan config'ten
  okur. Config mühürlü `validation.json` içine (`runConfig`, `attempts` yanında) ve DB'ye saklanan validation'a
  yazılır; trace'te `agent_run_config` olayı ve her deneme olayında `configHash`. Trace izin listesine yalnız
  `configHash`/`promptHash` (64 hex), `promptVersion`/`profile` (kelime) ve `totalMs` (sayı) eklendi.
  Bilinen sınırlar: `validation.json` içeriği manifest'e hash'lenmiyor (yalnız `manifestHash` eşleşmesi var); `configHash`'i
  manifeste koymak şema kararı gerektirir. Modeller SDK takma adları (`sonnet`/`opus`), gerçek model sürümü pinlenmiyor.
  Merge henüz yapılmadı.
- 2026-11-08: PR 4 sonrası açık noktalar değerlendirildi. Yapıldı: saklanan validation `recordedValidation()`
  tek fonksiyonundan geçiyor (yerel mühür ve DB aynı kaydı alır; doğrulayıcı `runConfig`/`attempts`'ı ezemez), testli.
  Ertelendi (gerekçeyle): `configHash`'in manifeste bağlanması (saklanan `validation.json`'u şimdilik hiçbir kod
  okumuyor; manifest şeması değişimi mevcut snapshot'larla uyumu etkiler, config'i tüketen bir taraf gelince karar
  verilir); gerçek model sürümü kaydı (`edit` imzasına SDK `init` modelini döndürmek gerekir, eval aşamasında ele alınır).
- 2026-11-08: Plan aşaması kodu tamamlandı (dal `feat/agent-plan-stage`, PR 4 dalından açıldı; PR 3 ve PR 4 henüz main'de
  değil, merge sırası 3 → 4 → bu PR), Opus review sonrası düzeltildi. `src/plan.ts`: katı JSON şeması v1 (dosyalar
  create/modify ve ebeveyn dosyalarıyla tutarlı, sıralı AC1..ACn kriterleri, paketler, sabit doğrulama yolu, belirsizlik
  bayrağı) ve `parsePlan` (32 KB sınırı, en fazla bir kod çiti, bilinmeyen anahtar yok). `AgentTask.plan` ayrı bir
  salt okunur oturum (`PLAN_PROFILE`, Sonnet, tek oturum); `runClaude` artık son metni döndürür, `edit` imzası aynı.
  Geçersiz plan → `PlanValidationError` (`agent_plan_invalid`, hata sınıfı `plan`, yeniden denenmez, kodlama başlamaz);
  belirsiz plan veya paket isteyen plan → `agent_plan_uncertain`; bayrak açık ama oturum yoksa `agent_plan_unavailable`.
  Plan oturumunun geçici hataları run'ın ortak geçici bekleme bütçesini kullanır ve `attempts`'e `plan_transient_retry`
  olarak yazılır. Bayrak `RunConfig.stages.plan`; açıkken config'e `plan` bloğu girer ve `configHash`'e dahildir,
  kapalıyken hash ve `recordedValidation` biçimi birebir aynıdır (sabit hash ve anahtar sırası testleri). Plan
  şeması v3 (`uses`: planner'ın seçtiği izinli kütüphaneler, her ad izinli listede olmalı; `packages` yalnız yeni
  bağımlılık). Kodlayıcıya planın dosya düzeni ve `uses` verilir; planlanan yeni dosya yazılmadıysa veya `uses`'taki
  kütüphane hiçbir kaynakta import edilmediyse bir kez onarım geri bildirimi gider (son denemede ve aynı sapma tekrar
  ederse run yalnız bu yüzden düşmez). Runtime navigasyona izin veriyorsa ve plan yeni bir ekran dosyası ekleyip toplam ekran sayısı 2+ oluyorsa `uses`'ta `@react-navigation/native` zorunludur; yoksa plan `navigation` nedeniyle reddedilir ve planner'a mevcut plan-retry yoluyla bir kez daha sorulur. Test yazıcı kaynağı yine görmez, ama parent'taki mevcut testID'ler dosya başına (`existingApp`, yalnız id'ler) verilir; böylece navigasyonlu uygulamada ekrana mevcut butonlara basarak gider. Runner'ın jest ortamında `expo-secure-store` için güvenilir, bellek içi bir sahte vardır (`runner/execute.mjs`, her testten önce sıfırlanır); anahtar/değer kuralları gerçek modüle uyar, böylece 'kapatıp açınca veri kalır' kriterleri test edilebilir. Shell commit'ine bağlı değildir, runner imajıyla gelir (`MORPH_RUNNER_IMAGE`). Kayda ve trace'e yalnız sayılar girer (`plan: {schemaVersion, files, criteria, testable, uses}`).
  Trace izin listesine `criteria` (sayı), `reason` (kelime) ve üç hata kodu eklendi. Bayrak `MORPH_AGENT_PLAN_STAGE=1`.
  Bilinen sınırlar: `consumer.ts` her hatayı `agent_pipeline_failed`'e indirdiği için kullanıcı belirsizlik nedenini
  görmez (`awaiting_user` işine kadar); plan sırasında mobil ilerleme kodu gitmiyor (`append_request_event` kod
  kısıtı doğrulanmadı); `consumer.test.ts` plan/stages geçişini kapsamıyor; plan profilindeki 8 tur / 120 sn hâlâ tahmin.
- 2026-11-08: Kalan "Sonrası" maddeleri (dal `feat/agent-stages-rest`, `feat/agent-plan-stage`'den açıldı; PR 3, 4 ve 5 henüz main'de değil)
  Opus tasarım review'undan sonra yapıldı; review kapsamı değiştirdi. Plan şeması v2: kriter başına `testable`, belirsizlik
  nedenleri sabit kelimeler (`ambiguous_target|missing_detail|out_of_scope`), bağımlılık isteyen plan ayrı hata
  (`agent_plan_needs_dependency`, kullanıcı cevaplayamaz). Test yazarı: araçsız, yalnız istek + plan dosya yolları +
  testable kriterler görür; çıktı katı doğrulanır (12 dosya, 8 KB, toplam 64 KB, yol `tests/ACn-ad.test.tsx`, import ve
  çağrı politikası), `FrozenTests` sha256 ile dondurulur, çalışma alanına/mühürlü dosyalara girmez, kodlayıcıya
  yalnız testID listesi ve kriter metni gider. Kayda ve trace'e sayı, hash ve kelime girer. Bayrak
  `MORPH_AGENT_TEST_WRITER=1` (plan bayrağı olmadan çalışmaz, kapalı kapanır). Plan/test geçersizse bir kez yeniden istenir
  (`budget` değil `plan`/`testWriter` bloğunda `maxRetries`, flag-off hash'i değişmez). Migration `20261108090000`:
  `awaiting_user`, `request_clarifications` (sabit nedenler, süre, kullanıcının cevabı), istemciye kapalı
  `agent_request_stages` (Opus: `agent_requests`'e sütun eklemek sahibe açardı), fenced `save_agent_stage`,
  idempotent `park_agent_request`, `answer/cancel_agent_request`, tembel süre dolumu, açık-istek listelerine yeni durum,
  lease dolunca aşama satırı olan isteğin yeniden kuyruğa alınması. Geri alma: `supabase/rollbacks/`. Senaryo betiği `supabase/tests/agent_stages.sql` (park, cevap, süre dolumu,
  iptal, yeniden claim, devralınan işin yazımının engellenmesi, istek başka yere taşınmışken kuyruğa alınmama, RLS
  görünürlüğü) RPC'leri `service_role` ile çalıştırır; geçici Postgres'te tüm migration'lar sırayla, geri alma ve yeniden
  uygulama ile doğrulandı. Heartbeat artık `job_not_running`'i görüp çalışmayı `AbortSignal` ile durdurur.
  `consumer.ts` aşama hatalarını sabit kodlara çevirir. Test yazarı açıkken yayın bu oturumda her zaman reddedilir
  (`agent_criteria_unmet`; koşu başlamadan, çünkü test koşusu henüz yok).
- 2026-11-08: Kod review (Opus) bulguları düzeltildi: `service_role` tablo yetkileri (eksikken bayrak kapalıyken bile
  lease dolumu iki claim fonksiyonunu kilitlerdi), cevaplanan işin cevabı ve sabitlenmiş bayrakları okuması (`attempt`
  1'den başlar), plan prompt'undaki şema sürümü (2), devralınan işin snapshot saklamasından önce lease denetimi, aşama
  kaydının `configHash` + cevap hash'ine + test hash'ine bağlanması, yeniden kuyruğa alma yalnız istek gerçekten
  `queued` olduysa, park yeniden denemesi (`result()` hata mesajını gizlediği için ham yanıt okunur), checkpoint
  hatasının isteği bitirmemesi, test kaynağı politikasının sıkılaştırılması (yorum/`requireActual`/köşeli parantez).
  Hâlâ açık: `storeChild` veritabanında iş sahipliğiyle korunmuyor (yalnız hemen öncesinde lease denetimi var);
  `queue.integration.ts` yeni migration'ı `service_role` ile oynatmıyor; `consumer.ts`'in cevap/park/devam akışı
  MemoryService ile uçtan uca test edilmiyor (birim düzeyinde `park`, hata kodları, heartbeat ve workflow resume
  testleri var); bekleyen bir istek tek kanalı herkes için bloke eder (TTL 2 saat), `MORPH_ALLOW_CLARIFY` açılmadan
  önce bilinmeli; `GET /requests/:id` tembel süre dolumunu çalıştırmaz.
- 2026-11-09: Önceki "hâlâ açık" listesinden kapananlar: runner `test` fazı ve mobil `awaiting_user` UI'ı (yukarıda);
  `consumer.ts` park → cevap → devam akışı `MemoryService` ile uçtan uca testli (`consumer-flow.test.ts`: park çağrısı
  nedenleri ve TTL'i, cevaplanan işin sabitlenmiş bayrakları ve cevabı plan/kodlayıcı prompt'una taşıması, clarify opt-in'i
  olmayan isteğin parklanmak yerine sabit kodla bitmesi); `queue.integration.ts` artık `storage_and_grants`,
  `pipeline_recovery` ve `agent_stages` migration'larını oynatır, `service_role` Supabase gibi `bypassrls` taşır ve
  `supabase/tests/agent_stages.sql` senaryosunu `service_role` ile çalıştırır (geçici Postgres'te geçti);
  park TTL'i `MORPH_CLARIFY_TTL_SECONDS` ile ayarlanır (60–7200 sn, varsayılan 2 saat). Düzeltme: `storeChild`
  için "DB'de fence yok" bulgusu düşünüldüğü kadar ciddi değil: `finish_agent_job` iş + worker + `running` durumuyla
  korunur, bu yüzden devralınmış bir worker yalnız kendi rastgele kimlikli, hiçbir yere bağlı olmayan bir snapshot
  bırakabilir (çöp toplama konusu); yayın veya durum değişikliği yapamaz. Hâlâ açık: `append_request_event` fence'siz,
  `GET /requests/:id` tembel süre dolumu çalıştırmaz, requeue `request_queued`/`request_running` olaylarını tekrar eder.
- 2026-11-09: Bekleyen (`awaiting_user`) istek artık tek kanalı tutmaz (`20261109090000_awaiting_user_frees_channel.sql`,
  geri alma betiği `supabase/rollbacks/`). `awaiting_user` meşgullük kontrollerinden ve `agent_requests_one_open`
  indeksinden çıktı; başka istek ve build alınabilir. Cevap verilirken kanal boş olmalı (`pipeline_busy`, soru açık kalır,
  backend 409, uygulama "daha sonra dene" der) ve yayınlanmış head değişmemiş olmalı (değiştiyse istek
  `clarification_base_changed` koduyla biter, iş açılmaz). Geçici Postgres'te migration, geri alma, yeniden uygulama ve
  `agent_stages.sql` senaryosu (yeni I/J bölümleri dahil) geçti. Çoklu kullanıcı için yayın modeli (kanal/branch
  kullanıcı başına) ayrı bir tasarım işi olarak açık; veri katmanı zaten `user_id` ile ayrık.

- 2026-11-09: Önceki "hâlâ açık" listesindeki üç veritabanı/API maddesi tek migration'da kapandı
  (ayrı dosya yok: proje henüz geliştirme aşamasında olduğu için `request_publish_events` ve `agent_stages` migration'larına katıldı). (1) `append_request_event`
  isteğe bağlı `p_job_id` + `p_worker_id` alır; verilirse iş `running` ve o worker'a ait olmalı, yoksa `job_not_running`
  (devralınmış worker olay yazamaz ve durur). İki worker da artık bunları geçirir; trigger ve eski iki argümanlı çağrı
  aynen çalışır. (2) Durum trigger'ı lease kaybı requeue'sunda (`running` → `queued`) `request_queued`'u, ardından gelen
  `request_running`'i tekrar yazmaz; cevap sonrası devam (`awaiting_user` → `queued` → `running`) olayları yine görünür.
  (3) `expire_clarifications_locked()` ile `GET /requests/:id` süresi geçmiş bir soruyu okurken önce bitirir
  (`clarification_expired`), uygulama ölü soruyu açık görmez. Geçici Postgres'te tüm migration'lar, `agent_stages.sql`
  (yeni K/L/M bölümleri) geçti. Hâlâ açık: çoklu kullanıcı yayın modeli (kanal/branch
  kullanıcı başına), ayrı tasarım işi.
- 2026-11-09: Proje yayında değil; geriye dönük uyumluluk, rollback betiği ve deploy sırası gerekmez. `supabase/rollbacks/` kaldırıldı,
  migration'lar gerektiğinde yeniden yazılabilir (yukarıdaki eski kayıtlardaki "geri alma" ifadeleri tarihseldir).
- 2026-11-09: Bölüm 2 (manifest hattı ve capability pack) kod tarafında bitti. Commit'ler: türetme (`derive.ts`), snapshot/S0 hash
  sütunu, agent-worker parent doğrulaması, runner sürüm kontrolü, capability pack. Geçici Postgres 17'de tüm migration'lar ve
  `agent_stages.sql` (yeni N bölümü: hash biçimi, değişmezlik, çocuk-parent hash eşleşmesi, legacy `finish_agent_job`) geçti.
  Açık/eksik: (1) runner image yeniden build edilip gerçek container'da denenmeli; (2) `queue.integration.ts` (Docker) hâlâ
  koşulmadı; (3) manifestin `permissions` alanı politika dosyasındaki beyan, gerçek native yapılandırmayla karşılaştırması
  bölüm 4; (4) `apps/shell/__tests__/shell.test.tsx` 822 ve 825. satırlarda önceden var olan lint (boş satır) hatası verir, bu işle ilgisiz.
- 2026-11-09: Bölüm 4 ve 5'in kod tarafı bitti (cihaz kanıtı, eval ortamında eski/yeni akış karşılaştırması ve sayısal eşikler açık). Gerçek Docker'da denendi
  (runner image'ı yeniden build edildi, HEAD commit'iyle): temiz S0 manifest kontrolü + lint + regresyon + export'tan geçti;
  render sırasında hata atan uygulama `regression_failed` ile reddedildi; tip hatası `typecheck_failed` ile reddedildi.
  Kısa notlar: runner her doğrulamada baştan `pnpm install` yaptığı için bir doğrulama yaklaşık 1,5-2 dk sürer; `queue.integration.ts` hâlâ koşulmadı.
- 2026-11-10: Bölüm 3 kodu bitti. Kaynak ve sürüm planda verilen upstream adresinden çıkarıldı (Revpact yalnız kullanıcının başka bir projesi, bağımlılık değil); upstream'deki `skills/ponytail/SKILL.md` ve `LICENSE` ile `96608e07…` commit'inde birebir eşleşme doğrulandı. Açık: etkisinin eval'de ölçülmesi (Oturum 2).
- 2026-11-10: Oturum 2, bölüm 0 altyapısı bitti (baseline henüz koşulmadı). `apps/agent-worker/src/eval/` (vaka şeması ve kontroller, puanlama, karşılaştırma, CLI), `eval/cases.json` (33 vaka), `eval/parents/`, `eval/README.md` (çalıştırma, baseline sırası, eşik ve cihaz kanıtı kontrol listeleri). Gerçek modelle bir vaka koşuldu (12 sn, rapor edilen 0,57 $). Kalan: baseline `--repeat 3`, yardımcı kollar, eşikler, bölüm 6.
- 2026-11-10: Bölüm 6'nın kod tarafı bitti (kamera runtime'ı, pack, regresyon, eval vakaları). Çalışırken bulunan hata: `useCameraPermissions()` test ortamında `null` değil `undefined` döndürür; `permission.granted`'a doğrudan erişen kamera uygulaması regresyon paketinde çökerdi. Pack örneği ve notu `if (!permission)` kalıbını öğretir. Açık: gerçek cihaz kontrolleri, yeni native build, baseline ve eşikler.
- 2026-11-10: Gerçek Docker'da kamera örneği doğrulandı. İlk deneme `TS2307: Cannot find module 'expo-camera'` ile reddedildi: kullanıcı uygulaması paketlerini kendi `peerDependencies`'inden çözer ve yalnız react/react-native vardı. Düzeltme: `core/user-app/package.json`'a `expo-camera` peer'i; ayrıca `deriveManifest` artık politikadaki her paketin user-app'te aynı kesin sürümle peer olarak tanımlı olmasını ister (`manifest_derive:user_app_peer_mismatch:<paket>`), böylece sonraki native paket aynı hataya sessizce düşemez. Düzeltmeden sonra kamera uygulaması manifest kontrolü, tip denetimi, lint, regresyon (gerçek `expo-camera` ile) ve export'tan geçti.
- 2026-11-10: `apps/agent-worker/test/queue.integration.ts` gerçek Docker/PostgreSQL 17 ile geçti. Test migration'ları, eşzamanlı intake/claim, yayınlanmış parent'a sabitleme, parent koruması, yayın zinciri dışlama ve terminal sonuçları; ayrıca `agent_stages.sql` içindeki netleştirme, süre dolumu, iptal, yeniden kuyruğa alma ve worker sahipliği senaryolarını kapsar. Önceki kayıtlardaki "queue.integration.ts koşulmadı" açığı kapandı.
- 2026-11-11: Son native paket eklemelerinin (`4b0535a`, `c2685f5`, `f03cd44`) gerçek Docker doğrulaması tamamlandı. Önceki altı koşu `handleSubscription.remove is not a function` ile reddedilmişti: runner'ın ürettiği Jest yapılandırması shell'in güvenilir `jest.setup.js` dosyasını yüklemiyor, ayrıca user-app peer'i farklı bir pnpm `expo-notifications` kopyası çözümleyebiliyordu. Runner artık shell commit'inde varsa bu kurulum dosyasını yükler ve bildirim paketi/alt yollarını shell kopyasına eşler. Düzeltilmiş image ile `reminder`, `location`, `photo-picker`, `secure-notes`, `file-share`, `background-task` örneklerinin altısı da ayrı temiz kurulumdan manifest kontrolü, tip denetimi, lint, regresyon ve iOS export adımlarını geçti (shell commit: `f03cd44`). Yerel `morph-build-runner:phase4` etiketi doğrulanan image'a güncellendi. Build-worker 24/24, agent-worker 155/155 test; iki pakette tip/lint, repo format kontrolü temiz. Gerçek cihaz/native build ve eval ölçümleri ayrı açık işler olarak kalır.

- 2026-11-11: Planın güncel kontrol listesi kod ve yerel eval kayıtlarıyla uzlaştırıldı: 43 vaka, 10 pack örneği, regresyon suite v3; bağlı kriter test runner’ı, mobil netleştirme UI’ı, beklerken kanalın serbest kalması ve olay yazımı sahiplik kontrolü doğru duruma getirildi. Eski baseline dosyaları bulundu; güncel set/shell için üç tekrarlı baseline ve yardımcı kollar hâlâ açık. Tarihsel ilerleme kayıtları kendi tarihleriyle korundu.
