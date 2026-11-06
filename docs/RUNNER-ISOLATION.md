# Faz 4 hazırlığı — runner izolasyonu

1 Kasım 2026, branch `feat/expo-shell`, başlangıç `d426a55`, Node `24.22.2`.
Bu kayıt yerel build runner sınırını kuran ilk kabulü anlatır. Sonraki shell API,
Claude Agent SDK ve scoped tool çalışması [AGENT-WORKER.md](AGENT-WORKER.md)
içindedir. Fly.io deployment bu kapsamın dışındadır.
Faz 3 cihaz kabulü [önceki kayıtta](MORPH-V2-WORKER-ACCEPTANCE.md) korunur.

## Güven sınırı

Supabase server key, EAS token, yerel CLI oturumları, Git repo ve Docker erişimi
yalnızca güvenilir controller tarafındadır. Snapshot kaynaklarını çalıştıran
runner ayrı bir image ve ayrı PID/mount/network alanında çalışır. Runner'a
host HOME, `.env`, `.git`, `/sources`, worker kodu veya Docker socket'i bağlanmaz.
Controller Docker yetkisi güvenilir operatör yetkisidir; agent tool'u olarak
sunulamaz.

1. Controller snapshot'ın package.json ve lockfile'ını committed seed ile
   karşılaştırır. Bu sürüm hâlâ yalnızca kaynak/asset değişikliğini destekler.
2. Minimal runner image yerelden inspect edilir ve job boyunca immutable image
   ID'siyle kullanılır. Image/Docker yoksa işlem durur; hostta export fallback'i yoktur.
3. İlk container sadece committed shell/S0 girdilerini salt okunur `/input`
   mount'undan alır. Snapshot bu container'a verilmez. Ağ açıkken frozen lock ve
   `--ignore-scripts` ile kurulum yapılır. Paketler job'a özel volume'dadır;
   ortak HOME, store veya dependency cache kullanılmaz.
4. İlk container kaldırılır. İkinci container aynı job volume'uyla ve
   `--network none` ile başlar. Snapshot salt okunur `/snapshot` mount'undan
   eklenir. Baseline/snapshot autolinking karşılaştırması, üç workspace typecheck'i,
   config hedef kontrolü ve gerçek Expo export burada yapılır.
5. Runner sonucunun tek taşıma biçimi boyutu sınırlı JSON/base64 byte protokolüdür.
   Host runner dosya ağacını, symlink'lerini, config'ini veya node_modules'ünü
   açmaz/kopyalamaz. Kaynak container kaldırılır; volume silinmeden yayın adımına
   geçilmez. Timeout/çıktı sınırında da `docker rm --force` çalışır.
6. Controller yalnızca hedef platformun doğrulanmış bundle/asset referanslarını
   kabul eder. Absolute/traversal yolları, duplicate girdiler, eksik dosyalar,
   yanlış runtime/project/channel ve boyut ihlalleri reddedilir. `metadata.json`
   yeniden oluşturulur; assetmap, source map, JS config ve ek alanlar taşınmaz.
   Bu kontrol özellikle EAS'in metadata yollarını kendi filesystem'inde
   çözümlemesinin host dosyalarını upload etmesini engeller.
7. EAS için hiç runner tarafından yazılmamış committed kaynaklardan dependency
   kurulumu yapılır; yalnızca yukarıdaki artifact byte'ları temiz publisher'ın
   `dist` dizinine yazılır. EAS `--skip-bundler` ile bu dizini kullanır.
   Republish ve reconcile da temiz committed publisher/tooling kullanır.
   Yeni build'lerin immutable publication plan/result kayıtlarına runner image
   ID'si eklenir; DB şeması değişmez.

Her container UID/GID `1000:1000`, read-only root filesystem, tüm capability'ler
kapalı, `no-new-privileges`, 2 CPU, 4 GiB RAM/swap toplam sınırı, 128 PID ve
256 MiB `/tmp` ile çalışır. Yalnızca job volume'ü ve `/tmp` yazılabilir.
Snapshot aşamasında ağ kapalıdır; kurulum aşamasındaki ağ sadece trusted seed'e
açıktır. Public Supabase URL/publishable key ve kontrollü crash bayrağı export
girdisi olabilir; server credential env'i kabul edilmez.

Bu sınır, controller/daemon ve image'ın güvenilir olduğu varsayımını kullanır;
kernel/container escape için VM izolasyonu iddiası değildir. Job volume disk
kotası bu yerel sürümde yoktur. Fly.io'da controller ile runner'ın fiziksel
yerleşimi, Docker endpoint erişimi, disk kotası ve hard-kill sonrası sahipsiz
resource temizliği ayrıca tasarlanmalıdır. Controller hard-kill olduğunda DB'nin
running/publishing kaydı eski fail-closed davranışıyla kuyruğu durdurur.
Dependency değişikliği desteği henüz yoktur. Sonraki agent aşamasında muhafazakâr
mobil kaynak deny-list'i eklendi; bu kontrol runtime sandbox garantisi değildir.

## Komutlar

Node `24.22.2` ve pnpm `11.6.0` kullan. Yerel Docker daemon çalışır olmalıdır.
Runner build context'i yalnızca aşağıdaki dizindir; repo/secret gönderilmez:

```bash
docker build -t morph-build-runner:phase4 apps/build-worker/runner
pnpm --filter @morph/build-worker test
pnpm --filter @morph/build-worker test:runner
node scripts/verify-runner-export.mjs
```

Son komut committed `1110a4b` S0'ını sahte public env ile gerçek iOS export'una
götürür; Supabase/EAS auth, hosted kayıt veya yayın yapmaz. `test:runner` Docker
erişimi yoksa skip etmez, başarısız olur. Testler gerçek key yerine rastgele
sentinel kullanır; değerleri çıktıya yazmaz.

`MORPH_RUNNER_IMAGE` varsayılanı `morph-build-runner:phase4`'tür; üretimde
operatörce seçilen immutable image ID'si kullanılmalıdır. Staging yerelde
Git'in ignore ettiği `<repo>/.runner-tmp` altındadır. Colima macOS `/var/folders`
tmpdir'ini varsayılan olarak paylaşmadığından staging Docker host tarafından
görülebilen bir dizinde olmalıdır. Gerekirse `MORPH_RUNNER_TMP` ile değiştir;
controller ve daemon aynı absolute yolu görmelidir.

`apps/build-worker/Dockerfile` güvenilir controller image'ıdır ve Docker CLI
içerir; runner image'ı değildir. `/sources` salt okunur, `/staging` ortak ve
yazılabilir olacak biçimde yapılandırılmalı; güvenilir Docker endpoint yalnızca
controller'a verilmelidir. Bu oturumda container içindeki controller'ın harici
daemon'la tam orkestrasyon topolojisi veya Fly.io deploy'u doğrulanmadı.
Yerel kabul Node controller → Linux Docker runner üzerinden yapıldı.

## Doğrulama

- 24 lint/typecheck görevi, 6 shell testi, 11 worker unit testi.
- 2 gerçek Docker testi: eksik image fail-closed; hostile koddan env/HOME/host
  dosyaları/CLI oturumları/proc/Docker socket/network erişimi reddi; salt okunur
  mount/root ve UID/capability kontrolleri; timeout sonrası alt süreç/container
  temizliği. Host sentinel ve salt okunur kaynak dosyası değişmedi.
- Gerçek S0 locked install → autolinking → typecheck → ağ kapalı iOS export:
  iki artifact, 2.332.661 byte. Native manifest hash'i Faz 3 ile aynı:
  `454608676eeacb577272d204a2a7c8c21564c20a0af27fe1102ec8da90f16766`.
  Public env fixture'ı/staging yolu farklı olduğundan HBC hash'i eski yayınla
  aynı olmak zorunda değildir; bu bir OTA veya cihaz kabulü değildir.
- Runner ve controller Docker image build'leri, güncel controller image'ında
  ağ kapalı 11 worker unit testi geçti. Hosted DB/Storage ve
  production EAS'e işlem yapılmadı; yeni snapshot/build/job yaratılmadı.

Makine kaydı: [runner-isolation-evidence.json](runner-isolation-evidence.json).
Docker sınırları [resmî run referansı](https://docs.docker.com/reference/cli/docker/container/run/)
ve [engine security dokümanı](https://docs.docker.com/engine/security/) ile
kontrol edildi. Artifact yolu kontrolü ayrıca kurulu EAS CLI 27.2.0'ın
`build/project/publish.js` içindeki `collectAssetsAsync` davranışına dayanır.

## Sonraki agent aşaması

`validateInRunner` publisher kurulumu veya EAS çağrısı yapmadan aynı izole
install/typecheck/export sınırını kullanır. Typecheck hataları en fazla 8.000
karakterlik untrusted onarım verisi olarak döner. Error message sabit koddur;
tanılar worker log'una taşınmaz. Başarı ve hata yolunda container/volume/staging
temizliği tamamlanmadan sonuç dönülmez. İlk kabulün image/hash kanıtı yukarıdaki
tarihsel JSON'da korunur; güncel agent kabulü kendi image ID'sini kaydeder.

Agent sözleşmesi, auth sınırı ve snapshot kabulü: [AGENT-WORKER.md](AGENT-WORKER.md).
