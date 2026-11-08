# Agent orkestrasyonu ve araç entegrasyonu: yapılacaklar

Tarih: 7 Kasım 2026
Durum: Başlandı (ilerleme için aşağıdaki onay kutularına bakın).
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

## Mevcut kod bulguları (apps/agent-worker)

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
- [ ] 20-30 gerçek istek, sabit parent snapshot'lar, geçti/kaldı kriterleri
- [ ] Tamamlanma başarısı, mevcut davranışın korunması, süre, token/maliyet ölçümü
- [ ] Baseline (mevcut akış) sonuçlarını kaydet
- [ ] Süre/maliyet için üst sınır hipotezi belirle
- [ ] Negatif test seti: prompt injection içeren doküman, keyfi URL, secret desenleri, eşzamanlı istek karışması

### 1. Orkestrasyon (apps/agent-worker)

#### PR 1: Tipli sonuçlar, davranış değişmeden (kod yazıldı, commit/merge bekliyor: dal `refactor/agent-typed-failures`)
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
- [x] **Sınıflandırma düzeltmesi (Opus review bulgusu, PR 2'den önce şart; commit'ler `2570e77`, `e274e6b`):** `classifyAgentDetail` içinde `token` çok geniş; "rate limit ... output tokens per minute", "max_tokens exceeded", "prompt is too long: N tokens" şu an `authentication` (fatal) çıkıyor. rate_limit/overloaded (HTTP 529 → transient) önce kontrol edilsin; auth şuna daraltılsın: `/\b(log.?in|unauthori[sz]ed|credential|api.?key|(invalid|expired|missing)\W+(\w+\W+)?token|oauth)\b/i`. `failures.test.ts` içindeki `"rate limit: bad token"` → authentication beklentisi buna göre güncellenmeli
- [x] Timeout dönüşümü (`claude.ts`) şu an test edilemiyor; `Budget`/enjekte edilebilir `query` ile testlenebilir yap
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
- [ ] Test yazarı aşaması: kodlayıcıdan ayrı oturum, kodu görmez; testler kodlamadan önce dondurulur, OTA'ya girmez
- [ ] Kriter ↔ test eşleştirmesi ve kriter başına `passed/failed/not_run` raporu; zorunlu kontrol geçmezse yayın yok
- [ ] `awaiting_user` durumu (DB şeması + mobil takip akışı); o zamana kadar belirsiz istek açıklayıcı sonuçla durur
- [ ] Kalıcı aşama durumu (`agent_requests` sütunu veya tablo) ve yeniden claim sonrası devam
- [ ] Aşama geçiş olayları: iç log + mobil istek durumu (teknik araç adı yok)
- [ ] Hata sınıfı: plan hatası → yalnız plan aşaması yeniden çalışır

### 2. Runtime uyumluluk manifesti ve capability pack
- [ ] Build'in sürümlü manifest üretmesi (`baseShellCommit`, `runtimeVersion`, `dependencyLockHash`, platform, tam sürümler, native modüller, build izinleri, izinli import yolları); hash'in build/snapshot kaydına bağlanması
- [ ] Worker'ın parent ile eşleşmeyi doğrulaması; agent'ın manifesti değiştirememesi
- [ ] Legacy parent (manifestsiz): mevcut React/React Native politikası, yeni native import reddedilir
- [ ] `SYSTEM_PROMPT` import/native kuralları manifestten türetilir
- [ ] Validator ve runner aynı manifesti kullanır; typecheck bağımlılıkları sürümlerle eşleşir
- [ ] Capability pack üretimi (tip + kısa not + 2-3 çalışan örnek, sürüme kilitli, manifestle aynı hash)
- [ ] Pack'in agent'a salt okunur verilmesi (workspace okuma sınırlarını genişletmeden)
- [ ] Manifest doğrulayıcısı için olumlu/olumsuz fixture'lar

### 3. Ponytail
- [ ] Kaynak, sürüm/commit, lisans, dosya özetlerini kaydet (Revpact kurulumu başlangıç referansı)
- [ ] Sabit içerik `code` profilinin prompt'una sürüm kaydıyla eklenir; onarım oturumları aynı sürümü alır
- [ ] Kısalık için izin akışı, hata yönetimi, erişilebilirlik, doğrulama çıkarılamaz
- [ ] Çalışma anında içerik hash doğrulaması
- [ ] Eval'de etkisini ölç

### 4. Doğrulama genişletmesi
- [ ] Tip bilgili lint + deprecation kuralları (TS derlemesi tek başına yetmez)
- [ ] Native izin build yapılandırmasının runtime izin akışından ayrı doğrulanması
- [ ] Sürümlü, agent'ın değiştiremediği güvenilir regresyon/native izin test paketi
- [ ] Cihaz kanıtı: platform, runtime, snapshot/senaryoyla ilişkili; değişen davranış için eski sonuç geçerli sayılmaz
- [ ] Kod ve doğrulama kurallarının/test altyapısının agent tarafından değiştirilememesi

### 5. Gözlemlenebilirlik ve devreye alma
- [ ] Skill/plan sürümü, plan kimliği, kontrol sonuçları, süre, maliyet/token kaydı; loglarda secret/gereksiz içerik yok
- [ ] Önce yayın kapalı değerlendirme ortamı; eski/yeni akışı aynı parent ve isteklerle karşılaştır
- [ ] Araç başına ayrı feature flag; istek başında sabitle; kapatmak doğrulama/import politikasını gevşetmesin; geri dönüşte yeni isteklerde önceki doğrulanmış akış
- [ ] Sayısal eşikleri baseline'dan sonra, kontrollü devreye almadan önce belirle

### 6. Teslim B: kamera destekli runtime (mobil altyapı işine bağlı)
- [ ] Kamera paketi, platform izinleri, shell binary'si ve bu build'e bağlı manifest
- [ ] İzin verme/reddetme/tekrar isteyememe/ekrandan çıkış senaryoları; gerçek cihaz kontrolleri
- [ ] Kamera özelliği eval setine eklenir

### 7. Açık sorular / sonraya
- [ ] Best-of-N yalnız zorlu/Opus kademesinde denensin mi (eval'e göre)
- [ ] Plan ve sınıflandırma için daha ucuz model (eval'de kalite düşmüyorsa)
- [ ] Çok ekranlı özellikte dosya bazlı paralel kodlama (eval'e göre)
- [ ] Orijinal plandaki küçük düzeltmeler: teslim A'yı alt aşamalara bölmek, kabul kriterlerine minimum negatif test kapsamı eklemek, sabitlenen içeriğin çalışma anı bütünlük kontrolü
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
  kodlayıcıya verilmez; kayda ve trace'e yalnız sayılar girer (`plan: {schemaVersion, files, criteria}`).
  Trace izin listesine `criteria` (sayı), `reason` (kelime) ve üç hata kodu eklendi. Bayrak `MORPH_AGENT_PLAN_STAGE=1`.
  Bilinen sınırlar: `consumer.ts` her hatayı `agent_pipeline_failed`'e indirdiği için kullanıcı belirsizlik nedenini
  görmez (`awaiting_user` işine kadar); plan sırasında mobil ilerleme kodu gitmiyor (`append_request_event` kod
  kısıtı doğrulanmadı); `consumer.test.ts` plan/stages geçişini kapsamıyor; plan profilindeki 8 tur / 120 sn hâlâ tahmin.
