# Yerel agent → snapshot akışı

Sonraki backend/kalıcılık kodu ve hosted onay engeli [AGENT-BACKEND.md](AGENT-BACKEND.md)
içindedir. Aşağıdaki bölüm önceki gerçek SDK yerel kabulünü anlatır.

Node `24.22.2`, pnpm `11.6.0`, Claude Agent SDK `0.3.316`.
Bu akış snapshot kabulü içindir; kuyruk, hosted snapshot yazma, EAS yayını ve
Fly.io deployment içermez. Kalıcı S0 DB/Storage'dan yalnızca okunur ve manifest,
dosya byte'ları, lockfile hash'i doğrulanır. Yerel çıktı `.morph/snapshots/<id>/`
altında tam kaynak, lockfile, manifest ve doğrulama kaydıdır.

## Sözleşme ve immutable shell girdileri

`packages/shell-api/src/index.d.ts` yalnızca `FeatureProps` ve storage/http/
telemetry adapter tiplerini içerir. Storage anahtarlarını host kullanıcı/snapshot
alanına göre scope etmelidir; HTTP izinleri, timeout ve secret filtreleme host'un
sorumluluğudur. Telemetry çağrısı host'a olay bildirir; snapshot'a credential vermez.
Bu tipler bir runtime uygulaması veya HTTP güvenlik sınırı değildir.

Kalıcı S0'ın shell'i `1110a4b59566544c10d3166e9caa54b242b94f8c`, runtime'ı
`morph-sdk58-v2`, lock hash'i
`328bb54010f7bbd351e62f14075d0cb8980d7524985afaf59ecaa9122076e50c`.
Bu shell props/adapter sağlamaz. İlk sayaç kabulü React local state kullanır;
`@morph/shell-api` import'u bu parent için reddedilir. Agent'a verilen `.d.ts`
önerilen v1 sözleşmesidir ve hash'i kabul kanıtında ayrı tutulur; eski shell'in
girdisi olarak sunulmaz. Adapter gerektiren snapshot'lar, adapter uygulaması ve
paket bağımlılıklarını içeren yeni committed shell/lockfile eşleşmesini bekler.
Build materialization çalışma ağacındaki lockfile'ı veya shell-api'yi eski S0'a
eklemez; eski committed blob'ları kullanmayı sürdürür.

## Dosya ve araç sınırı

Agent workspace'inde yalnızca tam parent `user-app/` ağacı ile salt okunur
`shell-api/index.d.ts` vardır. Shell, repo, `.git`, env veya node_modules
kopyalanmaz. SDK'nın `cwd`'si bu geçici dizindir; repo altında değildir.

Üç in-process MCP aracı sunulur: `list_dir`, `read_file`, `write_file`.
Yazma yalnızca `user-app/src/` altındaki `.ts`, `.tsx`, `.json` kaynaklarına
izin verir. Parent package.json, tsconfig ve eslint config byte'ları korunur.
Absolute/traversal/hidden yollar, backslash, native dizinler, symlink, hardlink,
özel dosyalar, dosya sayısı ve byte sınırları denetlenir. Contract okumaları
controller'ın sabit byte kopyasından döner. Her job'ın tek workspace yazarı scoped
araçlardır; başka bir yerel prosesin eşzamanlı filesystem müdahalesine karşı OS
sandbox iddiası yoktur. SDK child'ı güvenilir tooling'dir ve kaynak kodu çalıştırmaz.

SDK `tools: []` ile yerleşik araçları kapatır. Yalnızca üç MCP adı otomatik
onaylıdır; `dontAsk` modu diğer çağrıları reddeder. `PreToolUse` hook'u her çağrıyı
aynı kesin allowlist ile kontrol eder; init mesajında beklenmeyen tool varsa
oturum kapanır. Project/user settings ve session persistence kapalıdır.
Source-origin talimatlar prompt politikasını genişletemez.

`packages/validation` TypeScript AST'siyle import/re-export, dynamic import,
native/runtime erişimi, compiler suppression, korunan dosya ve boyut sınırlarını
kontrol eder. Bu muhafazakâr bir statik politikadır; her JS obfuscation biçimini
tespit ettiği veya mobil runtime'ı sandbox yaptığı iddia edilmez. Kod yalnızca
[ağ kapalı runner](RUNNER-ISOLATION.md) içinde typecheck/export edilir.

## Auth ve self-repair

`AGENT_AUTH_MODE` zorunludur. `subscription` yalnızca açıkça yerel kabul olarak
çağrılan kullanımda mevcut CLI oturumunu kullanır. `api_key` modu dolu
`ANTHROPIC_API_KEY` ister; hosted/multiuser kullanım bu modu kullanmalıdır.
API key seçildiğinde eski subscription env token'ları devralınmaz.
SDK subprocess env'i allowlist'ten yeniden kurulur: server/EAS/cloud anahtarları,
NODE_OPTIONS, alternatif provider URL'leri ve provider auth ayarları taşınmaz.
Yerel subscription auth için trusted CLI host HOME/keychain'ini kullanır; bu
yetki model araçlarına veya snapshot runner'ına verilmez.

En fazla üç yeni SDK oturumu: Sonnet, Sonnet, sonra iki doğrulama başarısızlığı
üzerine Opus. Her oturum en fazla 16 agent turn ve 180 saniyedir;
`maxBudgetUsd: 2` SDK'nın tahmini maliyet sınırıdır, kesin faturalama limiti
değildir. Auth/transport veya Docker/kurulum hatalarında kör retry yapılmaz.
Statik hata veya runner typecheck hatasında en fazla 8.000 karakterlik untrusted
geri bildirim yeni oturuma veri olarak verilir. Runner tanıları controller
log'larına yazılmaz. Export ve cleanup geçmeden valid artifact oluşturulmaz.

Snapshot dosyaları create-only yazılır ve salt okunur yapılır. Manifest hash'i
ve tüm kaynak/lock hash'leri readback'te doğrulanır; owner chmod yapabildiği için
filesystem modu tek başına immutable depolama garantisi sayılmaz. Güvenilen
manifest hash'i korunmalıdır. Hosted immutable snapshot kaydı bu yerel kabulün
parçası değildir.

## Komutlar

```bash
export PATH=/private/tmp/sprout-node/node_modules/node/bin:$PATH
pnpm --config.verify-deps-before-run=false lint
pnpm --config.verify-deps-before-run=false typecheck
node --test apps/agent-worker/test/*.test.ts packages/validation/test/*.test.ts
node --test apps/build-worker/test/*.test.ts
node --test apps/build-worker/test/runner.integration.ts
node --test apps/build-worker/test/validation.integration.ts
docker build -t morph-build-runner:phase4 apps/build-worker/runner
AGENT_AUTH_MODE=subscription node scripts/accept-agent-snapshot.mjs
```

Son komut gerçek Anthropic çağrısı yapar; user-app kaynakları, `.d.ts` ve istek
metni model sağlayıcısına gider. Bu oturumda kullanıcı bu aktarımı açıkça
onayladı. Sonuç `docs/agent-snapshot-evidence.json` içindedir. Script aynı parent
için tekrar çalıştırıldığında yeni yerel snapshot kimliği üretir; mevcut artifact
üzerine yazmaz. Runner/image yoksa host fallback'i yapılmaz.

## Doğrulanan resmî kaynaklar

1 Kasım 2026 tarihinde resmî [TypeScript API](https://code.claude.com/docs/en/agent-sdk/typescript),
[custom tools](https://code.claude.com/docs/en/agent-sdk/custom-tools) ve
[quickstart/auth](https://code.claude.com/docs/en/agent-sdk/quickstart) incelendi;
API şekilleri kurulu paketin `sdk.d.ts` dosyasıyla da kontrol edildi.
`allowedTools` erişim sınırı değildir; bu nedenle ayrıca `tools: []`, permission
modu ve hook kullanılır. Anthropic, ürünlerde claude.ai login/rate limit sunmayı
ön onaya bağlar; subscription yolu genel kullanıcı auth seçeneği değildir.
