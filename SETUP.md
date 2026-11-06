# Morph geliştirme ortamı

Faz 3 kalıcı snapshot/build, queue, worker ve bekleyen production kabulü:
[Build worker kurulumu ve komutları](docs/BUILD-WORKER.md).

## Node ve kurulum

```bash
nvm install && nvm use
pnpm install --frozen-lockfile
pnpm turbo run typecheck lint --force
pnpm --filter @morph/shell test
pnpm shell:export
```

Node `24.22.2` / pnpm `11.6.0` kullanılır. Önceki Node 20 ayarı güncel
Expo SDK 58 ve pnpm 11 ile uyumsuzdu. SDK 58, Node `^22.13 || ^24.3 || ^26`
kabul eder; proje tekrar üretilebilirlik için Node 24 LTS'i sabitler.
Expo `58.0.22`, React `19.3.0`, RN `0.88.1`, EAS CLI `27.2.0` lockfile'dadır.
Shell workspace’lerinde TypeScript `6.0.3` kullanılır (Expo SDK önerisi).
EAS config loader `@expo/require-utils@55.0.8` hâlâ TS 5 peer tanımladığı için
yalnızca bu paket için `6.0.3` uyumluluk istisnası kaydedildi; config, export ve
EAS CLI bu sürümde ayrıca doğrulandı. Global `eas` yerine aşağıdaki workspace komutlarını kullan.

`pnpm-workspace.yaml` içindeki release-age istisnaları yalnızca seçilen Expo
sürümleridir. İsteğe bağlı watcher/dtrace/protobuf/unrs kurulum scriptleri
`allowBuilds: false` ile kapalıdır; native hazır paketleri kullanılır.
Kurulum ve bundle/test kontrolleri bu politikayla geçmelidir.

## Expo shell

```bash
pnpm shell:start
# Yerel native derleme; Xcode/CocoaPods veya Android SDK gerekir:
pnpm --filter @morph/shell ios
pnpm --filter @morph/shell android
```

Expo Go UI geliştirmede kullanılabilir; OTA kabul testi yerine geçmez.
Shell `core/shell`, S0 `core/user-app`, host `apps/shell` dizinindedir.
Backend henüz yok: istek gönderme düğmesi kapalıdır ve sahte job oluşturulmaz.

## EAS ve manuel OTA

Proje: `@tsdmrfth/morph-shell` / `700796af-417d-4d13-8ee2-f34cfe4f825c`.
Channel `production`, bağlı EAS branch `production`, runtime
`morph-sdk58-v2`. EAS branch'i Git branch'iyle aynı şey değildir.
Morph yeniden adlandırması bundle identifier/package, scheme ve runtime değerlerini değiştirir. Yeni native build gerekir; eski binary Morph runtime yayınlarını alamaz. [EAS slug değiştirilemediği için](https://github.com/expo/fyi/blob/main/eas-project-id.md) `morph-shell` yeni bir EAS projesidir; önceki proje ve yayın geçmişi arşiv olarak korunur. Önceki testler ve hash kayıtları yalnızca yeniden adlandırma öncesini belgeler.

Proje kimliği ve update URL'si public config'tir; token repoya girmez.

Aşağıdaki komutları **apps/shell dizininde** çalıştır:

```bash
pnpm eas whoami
pnpm eas project:info
pnpm eas channel:view production
# Hesap/proje bağlantısı bu repoda yapıldı; yeniden eas init çalıştırmak gerekmez.

# Yeniden adlandırma öncesi üretilmiş ios/android dizinleri varsa önce yeniden üret:
# --clean üretilmiş native dizinleri silip app.config.ts üzerinden yeniden oluşturur.
pnpm exec expo prebuild --clean --no-install

# Update destekli yerel release binary (simülatör):
pnpm exec expo run:ios --configuration Release --no-bundler
# Alternatif EAS build: üretim channel'ını kullanan simülatör profili
pnpm eas build --profile simulator --platform ios
# Tek fiziksel test cihazı için internal build:
pnpm eas build --profile production --platform ios

# Çalışan S0'ı önce yayınla ve group/update kimliklerini kaydet:
pnpm eas update --channel production --environment production --platform ios --message 'S0 baseline' --non-interactive --json
# UserApp üzerinde küçük değişiklikten sonra aynı komutla S1 yayınla.
```

Native yüzey/SDK değiştiğinde runtime'ı artırıp yeni binary üret.
Yerel release binary için `expo-channel-name: production` native config'e
özellikle eklenir. `expo run:ios` sonundaki geliştirme URL'si sorulursa iptal
et; release uygulamasını normal başlat.

Panelden kontrol/indirme, ardından “Yeniden başlat ve uygula” ile update'i aç.
Cihaz panelindeki `updateId`, CLI çıktısındaki platform update `id` değeridir;
rollback'te kullanılan `group` kimliği farklıdır. Sadece publish başarılı diye
cihazın yeni sürümü çalıştırdığı varsayılmaz. Binary oluşturulduktan önceki
yayın, embedded update daha yeniyse başlangıçta seçilmeyebilir; yeni S1 yayınla.

Kontrollü render hatası (yalnızca bu tek cihazlı test projesinde):

```bash
EXPO_PUBLIC_MORPH_TEST_CRASH=1 pnpm eas update --channel production --environment production --platform ios --message 'controlled render failure' --non-interactive --json
# Önce çalışan group kimliğini doğru kaydet; bu komut kaynak derlemez:
pnpm eas update:republish --group <WORKING_GROUP_ID> --destination-channel production --platform ios --message 'manual rollback' --non-interactive --json
```

Crash bayrağı EAS production ortamında saklanmaz; yalnızca komut süresince
public bundle test girdisidir. Normal yayınlarda unset olmalı. Republish yeni
group/update kimliği oluşturur; aynı kaynak snapshot'ına eşlendiğini kaydet.
Cold restart sonrasında eski sürüm açılıp arka planda yenisi indirilebilir;
gerekirse indirme tamamlandıktan sonra tekrar cold restart yap. Render fallback
shell'i erişilebilir bırakır, başlangıç/sonsuz döngü kaçışını garanti etmez.

[SDK paket haritası](https://docs.expo.dev/versions/latest/),
[monorepo](https://docs.expo.dev/guides/monorepos/),
[EAS CLI](https://docs.expo.dev/eas/cli/),
[Update kurulumu](https://docs.expo.dev/eas-update/getting-started/),
[rollback](https://docs.expo.dev/eas-update/rollbacks/) resmi referanslardır.

## Supabase

Proje `jvvejdvrgmtttfqwvulj` olarak bağlandı. Şema/RLS migration'ları ve
`20261031180000_storage_and_grants.sql` uygulandı; DB tipleri uzak projeden
üretildi. `snapshot_blobs` private bucket'ı yalnızca sunucu/worker erişimine
açıktır; object key `snapshots/{userId}/{snapshotId}/{path}` şeklindedir.
Mobil kullanıcılar kaynak dosyalarını doğrudan okuyamaz veya yazamaz.

Kök `.env` dosyasında public URL ve publishable key olmalı:

```dotenv
SUPABASE_URL=https://jvvejdvrgmtttfqwvulj.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...
# SUPABASE_ANON_KEY mevcut kurulumlar için fallback olarak desteklenir.
```

Mobil public değerlerini hazırlamak için repo kökünde:

```bash
pnpm shell:env
pnpm shell:start
```

`pnpm shell:env` sadece public URL/key'i gitignore edilen
`apps/shell/.env.local` içine kopyalar; bağlı project-ref eşleşmesini ve anahtarın
publishable/anon olmasını kontrol eder. Secret/service-role anahtarları kopyalanmaz.
EAS `production` ortamında aynı iki public değer `EXPO_PUBLIC_SUPABASE_URL` ve
`EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` olarak ayarlandı. Başka bir proje veya
anahtar kullanıldığında EAS değerlerini de güncelle.

Auth istemcisi `core/shell/src/mobileAuth.ts` içindedir. AsyncStorage ile oturum
kalıcıdır; refresh yalnızca uygulama aktifken çalışır. Saklanan session tek
başına giriş kanıtı sayılmaz: kullanıcı Auth sunucusunda `getUser` ile doğrulanır.
Aynı kullanıcının token yenilemesi UserApp state'ini sıfırlamaz. Giriş yapılmadan
UserApp mount edilmez; yapılandırmasız geliştirme modunda S0 ve durum paneli
çalışmaya devam eder. Backend hazır olmadığı için girişten sonra da istek düğmesi
kapalıdır. Bu düzen ayrı bir JS sandbox veya token izolasyonu sağlamaz.

AsyncStorage native modülü nedeniyle runtime `morph-sdk58-v2` oldu; eski
binary'ye OTA ile auth eklenmez. Morph v2 binary'sini yeniden derle.

Tek kalıcı test kullanıcını Dashboard → Authentication → Users → Add user →
Create user üzerinden e-posta/şifre ile oluştur; e-posta doğrulaması gereğini
bu hesap için dashboard'da tamamla. Uygulamadan bu bilgilerle giriş yap.
Bu MVP'de uygulama içi kayıt, şifre sıfırlama veya OAuth akışı yoktur.
Şifreni veya server anahtarlarını sohbete yazmana gerek yok.

Sonraki şema değişikliklerinde:

```bash
supabase db push --dry-run
supabase db push
supabase gen types typescript --linked --schema public > packages/db/src/generated-types.ts
```

Gerçek servis smoke testi (iki geçici, e-posta göndermeyen hesap oluşturur,
Auth/RLS/Storage kontrollerinden sonra temizler):

```bash
node scripts/verify-supabase.mjs
```

Bu script CLI'ın mevcut yönetici oturumuyla admin anahtarını sadece süreç
belleğinde kullanır; mobil bundle'a girmez, `.env` içine yazmaz ve çıktıya basmaz.
Yerel Supabase isteğe bağlıdır ve Docker gerektirir; hosted proje için gerekmez.

Kanıt ve sınırlar: [docs/SUPABASE-TEST.md](docs/SUPABASE-TEST.md).
Referans: [resmî React Native auth kurulumu](https://supabase.com/docs/guides/auth/quickstarts/react-native),
[private bucket modeli](https://supabase.com/docs/guides/storage/buckets/fundamentals).

## S0 kaynak girdilerini sabitleme

```bash
pnpm snapshot:s0 1110a4b
# JSON çıktısını kaydetmek için doğrudan script kullanılabilir:
node scripts/prepare-s0.mjs 1110a4b > /tmp/morph-s0.json
```

Script shell commit'ini tam hash'e çözer, `core/user-app` kaynak manifestini,
shell/host/config dosyalarının hash'lerini, runtime ve kök lockfile SHA-256 değerini
Git blob'larından okur. Yerel `.env`, native build ürünleri ve commit edilmemiş
kaynaklar girdilere girmez. Symlink/submodule kaynak girdileri reddedilir.
`sourceManifestHash`, yol sıralı `{path, sha256}` dizisinin boşluksuz ve son
satır sonu olmayan UTF-8 JSON gösteriminin SHA-256 değeridir.
Bu geliştirme seed'inin yerel kaynak envanteridir; bağımsız agent workspace
formatı, Storage kaydı, dependency doğrulaması veya yayın kanıtı sayılmaz.
Runtime için commit'teki config içinde literal string gerekir; dinamik config
kullanılırsa script açık hata verir. [İlk envanter](docs/s0-source-1110a4b.json)
eski dirty OTA yayınının kaynağı olarak kullanılamaz.
