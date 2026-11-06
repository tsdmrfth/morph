# Expo shell — manuel kabul testi

> Bu kayıt Morph yeniden adlandırmasından önceki testleri belgeler. Eski proje, runtime, ortam değişkeni ve ekran adları tarihsel doğruluk için korunmuştur. Güncel yapılandırma için [SETUP.md](../SETUP.md) dosyasına bakın. Bu sonuçlar Morph native build'ini doğrulamaz.

Tarih: 31 Ekim 2026 (Europe/Istanbul). Branch: `feat/expo-shell`.

## Sonuç ve sınır

**iOS release binary, S0 açılışı, render fallback + overlay, gerçek OTA ekran
değişikliği ve yeniden derlemeden republish/cold restart geri dönüşü doğrulandı.**
Android yalnızca bundle üretiminden geçti; Android cihaz testi yapılmadı.
Supabase oturumu, migration ve Storage bağlantısı yapılandırılmadı.

Yayınlar Git HEAD `c2296a1b7270a1cd42812c1d6a8c5fa41001520c` üzerinde **dirty
working tree** ile yapıldı. HEAD tek başına shell kaynaklarını temsil etmiyor.
Manuel kaynak dosya SHA-256 kayıtları ve lockfile hash'i
[ota-evidence.json](ota-evidence.json) içindedir. S1, S0'ın yalnızca label ve
başlık değişikliğidir; kontrollü hata aynı S1 + komutluk public test bayrağıdır.
Immutable shell commit'i/snapshot Storage kaydı ve kalıcı DB build eşlemeleri
henüz yoktur. Worker tekrar üretilebilirlik kabulünden önce shell kaynakları
commit'e sabitlenmeli ve yeni girdilerle test tekrarlanmalıdır.

Repo son durumda S0 seed'ini içerir. Test projesi ve simülatör doğrulanmış S1'in
republish sürümünde bırakıldı. Test yayınlarından sonra shell geliştirme araçları
TS 6.0.3'e geçirildi; son kaynaklar lint/typecheck/test ve iki platform export ile
ayrıca doğrulandı. Native binary bu son dev-tool değişikliğinden önce derlendi.

## Ortam ve hedef

| Alan | Doğrulanan değer |
|---|---|
| Node / pnpm | 24.22.2 / 11.6.0 |
| Expo / React / React Native | 58.0.22 / 19.3.0 / 0.88.1 |
| EAS CLI | Workspace'e sabitlenmiş 27.2.0 (global kurulum 23.0.0 kullanılmadı) |
| Native araçlar | Xcode 26.6; CocoaPods kurulum ve release derlemesi başarılı |
| Test platformu | iPhone SE (3rd generation), iOS 26.5 simülatörü |
| Binary | Yerel `expo run:ios --configuration Release --no-bundler`; Expo Go değil |
| EAS proje | `@tsdmrfth/sprout-shell` |
| Project ID | `72d774ad-312d-44da-8452-5d04f32659e6` |
| Channel → EAS branch | `production` → `production-mvp` |
| Runtime | `sprout-sdk58-v1` |
| EAS production environment | Plain text / Sensitive değişken bulunmadı; auth verisi yayınlanmadı |

İlk Node 26 kontrolü eski `>=20 <21` engine ile uyuşmuyordu; Node 20 ayrıca pnpm
11 ve SDK 58 minimumuna uymuyor. `.nvmrc` Node 24 LTS olarak güncellendi; bu
çalışmada sistem Node kurulumu değiştirilmeden `/private/tmp` altındaki Node 24
kullanıldı. Sonraki oturumda `nvm install && nvm use` çalıştırılmalı.

## Yayın ve cihaz kimlikleri

Saatler İstanbul saatidir. EAS'in group kimliği ile cihazın update kimliği farklıdır.

| Kaynak / işlem | Saat | EAS group | iOS update ID |
|---|---|---|---|
| S0 baseline | 17:34:46 | `375641f5-e044-40a8-ac71-a29a168f192b` | `01a19262-6deb-7164-a67b-a0a41f74dc74` |
| S1 ekran değişikliği | 17:45:08 | `7e9caa66-5d14-470d-8caa-e1dc2ca8c883` | `01a1926b-ec6f-7a9e-9fdb-765bede99b6b` |
| S1 + kontrollü render hatası | 17:47:15 | `7175631b-82d0-4e95-bf47-26e3b1d18729` | `01a1926d-db36-7f3e-8464-33830a066bfe` |
| Çalışan S1 group'unu republish | 17:48:19 | `7cde0d4f-0a80-4b21-b9fd-0f6d0ce06d43` | `01a1926e-d3cc-72e5-af02-3d3f283e61e1` |

Embedded S0 update ID: `b59001c9-d454-40b5-89fc-97bab5b5894d`.

## Gözlenen akış

1. Release binary “SPROUT / S0 — Bir fikirle başla.” ekranını açtı. Panelde
   channel `production`, runtime `sprout-sdk58-v1`, embedded `true` görüldü.
   Baseline EAS yayını binary'den eski olduğu için başlangıçta embedded sürüm
   seçildi; bu durum OTA başarısı sayılmadı.
2. UserApp label'ı `SPROUT / S1`, başlığı “İlk OTA güncellemen hazır.” yapılıp
   `--channel production --environment production --platform ios` ile yayınlandı.
   Panelden kontrol/indirme ve “Yeniden başlat ve uygula” sonrası değişen ekran
   görüldü; panelde S1 update ID ve embedded `false` doğrulandı.
3. `EXPO_PUBLIC_SPROUT_TEST_CRASH=1` yalnızca publish komutuna verilerek render
   hatası yayınlandı. İndirme/uygulama sonrası “Uygulama açılamadı” fallback'i,
   “Tekrar dene” ve Sprout düğmesi görünür kaldı. Panel açıldı; hatalı update ID,
   channel/runtime ve kapalı istek düğmesi okunabildi. Backend işi uydurulmadı.
4. Önceden cihazda doğrulanan S1 group'u republish edildi:

   ```bash
   pnpm eas update:republish --group 7e9caa66-5d14-470d-8caa-e1dc2ca8c883 --destination-channel production --platform ios --message 'Manual rollback to verified S1' --non-interactive --json
   ```

   CLI yalnızca republish yaptı; export/dependency install/build çalışmadı.
5. Simülatör uygulama süreci sonlandırılıp normal başlatıldı. **İlk cold restart**
   hatalı sürümün fallback'ini açtı; native Expo Updates logunda arka plan sonucu
   `NewUpdateLoaded` ve `downloadCompleteWithUpdate` görüldü.
6. İndirme tamamlandıktan sonraki **ikinci cold restart** S1 ekranını açtı.
   Panelde yeni republish update ID, embedded `false` ve emergency `false`
   görüldü. Native Updates DB'sinde bu update için başarılı başlangıç sayısı 1
   kaydedildi. DB tanı sayacı render hatasını fatal başlangıç hatası saymaz;
   fallback/overlay doğrulaması ayrıca gerçek UI üzerinden yapıldı.

## Otomatik kontroller

- `pnpm turbo run typecheck lint --force`: 24 görev, tümü başarılı.
- `pnpm --filter @morph/shell test`: S0 mount/kapalı gönderim ve render
  hatasında fallback + panel erişimini doğrulayan 2 test başarılı.
- `pnpm --filter @morph/shell exec expo install --check`: başarılı.
- `pnpm peers check`: peer uyumsuzluğu yok. SDK'nın önerdiği TS 6 için EAS
  config loader'ın TS 5 peer metadata'sına dar ve belgeli istisna uygulanıyor.
- `pnpm shell:export`: iOS ve Android Hermes bundle üretimi başarılı.
- `git diff --check`: başarılı.

Metro'nun Expo autolinking çözümlemesi kullanıldı. pnpm izole kurulumda aynı
native sürümün farklı peer bağlamları var; Metro host native modüllerini seçiyor.
Jest, host paketlerini explicit eşler. iOS release derlemesi ve cihaz akışı bu
kurulumla geçti. Expo CLI özeti sıfır hata, iki uyarı raporladı; ham Xcode
logunda ayrıca bağımlılıklara ait compiler/linker uyarıları (nullability, eski
warning grupları, duplicate libraries), Expo `CoreModule` linkleme bildirimi ve
AppIntents metadata atlama kaydı vardı. Derleme tamamlandı.
CocoaPods ilk kurulumunda ağ indirmeleri zaman aldı. UI erişim aracı ilk denemede
zaman aşımına uğradı; yeniden seçimden sonra AX/screenshot ile ekranlar ve
panel davranışı doğrulandı.

## Kalan işler

- Supabase proje/public config sağlandıktan sonra mobil session akışı, session
  saklama/yenileme ve gerçek auth doğrulaması.
- Migration, Storage bucket ve RLS'in gerçek projede doğrulanması.
- Sabit shell commit'i ve immutable S0/snapshot manifesti; worker'a geçerken
  snapshot/lockfile/build girdilerinin kalıcı eşlemesi.
- EAS cloud build profilleri ve fiziksel cihaz/Android testleri çalıştırılmadı.
- Başlangıç/import hatası veya sonsuz döngü senaryosu denenmedi; render boundary
  bu durumlarda shell erişimini garanti etmez.
- Faz 3 worker yayınlarıyla aynı OTA/rollback kabul testini tekrarlamak. Agent
  entegrasyonuna bu doğrulama tamamlanmadan başlanmayacak.
