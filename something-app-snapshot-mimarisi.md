# Sprout - Snapshot Tabanli Kod Mimarisi

## 1. Karar ve Hedef

Sprout, kullanicinin dogal dil istegiyle kendi mobil uygulamasini degistirdigi bir sistemdir. Agent, kullanici uygulamasinin React Native/TypeScript kaynak kodunda serbestce degisiklik yapar; ana ekran, navigasyon, ekranlar, bilesenler ve state bu alana dahildir.

Agent'in degistiremedigi tek kod siniri, her surumde kullanici uygulamasinin ustunde calisan immutable `app-shell`dir. Shell:

- yeni istek gonderme floating overlay'ini,
- surum gecmisi ve rollback kontrolunu,
- kimlik dogrulama, OTA update ve hata yakalamayi,
- kullanici uygulamasinin mount noktasini

saglar. Kullanici uygulamasi bozulsa veya agent tum navigasyonu degistirse bile bu kontroller erisilebilir kalir.

**Temel gereksinimler:**

- React Native / Expo / TypeScript
- Her kullanici icin ayri kaynak snapshot'i ve ayri OTA bundle
- Agent'in native binary disindaki tum JS/TS uygulama katmanini degistirebilmesi
- Native modul, Expo config plugin'i, permission veya Pod/Gradle degisikligi gerektiren taleplerin OTA yerine yeni binary gerektirdiginin acikca tespit edilmesi
- Onceki calisan surume atomik rollback

## 2. Uygulama Siniri

```text
Native binary
  |
  +-- app-shell (git, immutable)
  |     |- Auth ve session
  |     |- expo-updates istemcisi
  |     |- Floating request + version/rollback overlay
  |     |- Global error boundary ve crash reporting
  |     `- <UserApp snapshot={activeSnapshot} />
  |
  `-- user-app (obje depolama, agent tarafindan degistirilebilir)
        |- App.tsx
        |- navigation/
        |- screens/
        |- components/
        |- state/
        `- package.json dependency bildirimi
```

`app-shell`, `UserApp`i render eder; ancak shell overlay'i kullanici uygulamasindan sonra ve daha yuksek z-index ile render edilir. Overlay'in gorunurlugu, navigation'i ve callback'leri shell tarafindan sahiplenilir. Agent overlay import edemez, degistiremez veya gizleyemez.

Bu bir sandbox degildir: user-app kodu ayni React Native JS runtime'inda calisir. Bu nedenle agent output'u urunun guvenilir kodu olarak ele alinir. Hassas veri ve yetkili islemler backend tarafinda kullanici oturumu, kaynak sahipligi ve sunucu politikalariyla korunur.

## 3. Kalici Model

Kullanici uygulamasi feature veya layout pointer'larinin bilesimi olarak degil, tam bir immutable kaynak snapshot'i olarak surumlenir.

```text
user_apps
|- userId
|- activeSnapshotId
|- activeRuntimeVersion
`- updatedAt

app_snapshots
|- snapshotId
|- userId
|- parentSnapshotId
|- baseShellCommit
|- runtimeVersion
|- sourceManifestHash
|- dependencyLockHash
|- status: queued | generating | validating | buildable | published | failed
|- requestSummary
`- createdAt

snapshot_blobs (obje depolama)
  snapshots/{userId}/{snapshotId}/{path}
  -- App.tsx, src/**, package.json, lockfile, asset manifesti

builds
|- buildId
|- userId, snapshotId
|- shellCommit, runtimeVersion, dependencyLockHash
|- status: queued | running | published | failed
|- bundleManifestUrl
`- logsUrl
```

Snapshot, kaynak manifestindeki her dosyanin yolunu ve SHA-256 hash'ini tasir. Blob'lar content-addressed saklanabilir; yeni snapshot yalnizca degisen dosyalari ekler. Bu, tam snapshot semantigini korurken depolama tekrarini azaltir.

`activeSnapshotId` yalnizca basarili publish sonrasinda atomik degisir. Build, o anki active pointer'lari okumaz; kuyruga alindiginda sabitlenen `{ snapshotId, baseShellCommit, runtimeVersion, dependencyLockHash }` girdisini kullanir.

## 4. Agent Workspace ve Istek Akisi

Kullanici U1, "Ana ekrana gorev listesi ekle" dediginde:

1. Backend U1'in `activeSnapshotId = S12` degerini base snapshot olarak kaydeder ve `S13` icin job acar.
2. Worker, `S12` kaynaklarini ve agent'a salt-okunur sunulan shell API tiplerini gecici bir workspace'e materialize eder.
3. Agent `user-app/` altinda istedigi JS/TS dosyasini ekler veya degistirir. Ornegin `App.tsx`, `src/navigation/`, `src/screens/Home.tsx` ve `src/state/tasks.ts`.
4. Agent sonucu tam dosya manifesti olarak teslim eder. Workspace disindaki degisiklikler, shell veya native config dosyalarina dokunma denemeleri bu noktada reddedilir.
5. Validator, yeni kaynaklardan immutable `S13` snapshot'ini olusturur. `S12` hala aktifse `S13` build kuyruguna girer. Kullanici arada baska bir yayin yaptiysa istek yeni aktif snapshot'a yeniden uygulanir veya conflict olarak tekrar agent'a verilir.
6. Build worker `S13` ve sabitlenmis shell commit'i ile Expo export calistirir.
7. Basarili bundle kullaniciya ozel OTA manifestine baglanir; ardindan `activeSnapshotId = S13` atomik olarak guncellenir.
8. Cihaz bildirim alir, update'i indirir ve kullanicinin onayiyla yeniden yuklenir.

Ornek olarak kullanici daha sonra "Gorev kartlarini ekranin en altina tasi" derse agent `S13`u acar ve `Home.tsx` veya ilgili navigation/component kodunu degistirir. Bu istek ayri bir layout mekanizmasina gitmez; normal bir kaynak kodu degisikligidir.

## 5. Korunan Shell Davranisi

Shell'in floating overlay'i iki eylem sunar:

- Yeni istek: kullanicinin agent'a degisiklik istegi gondermesini saglar.
- Surumler: yayinlanmis snapshot listesini gosterir ve onceki bir snapshot'i yeniden publish etmeyi saglar.

Rollback yeni bir kaynak mutasyonu degildir. Secilen eski snapshot icin yeni bir build/publish kaydi uretilir ve `activeSnapshotId` basarili bundle'a atomik olarak ilerletilir. Boylece eski snapshot'in kaynagi, lockfile'i ve runtime uyumlulugu denetlenebilir kalir.

Global error boundary shell'de bulunur. `UserApp` render asamasinda cokse shell fallback ekrani, floating request ve rollback overlay'i calismaya devam eder. Async/event handler hatalari icin user-app telemetry API'si ve global unhandled-error raporlama kullanilir.

## 6. Validasyon ve Dependency Politikasi

Agent genis JS/TS esnekligine sahiptir; kontrol noktasi layout veya feature API'si degil, yayinlanabilir Expo projesidir.

1. **Dosya siniri:** Agent yalnizca `user-app/` altina yazabilir. `app-shell`, native proje dosyalari, Expo config, signing ve update ayarlari salt-okunurdur.
2. **Native tespit:** Dependency taramasi, Expo autolinking, config plugin, pod/gradle ve binary'de olmayan Expo API kullanimini kontrol eder. Gerekirse job `failed_native_binary_required` olur; OTA bundle uretilmez.
3. **Kilitleme:** Dependency cozumlemesi deterministik lockfile uretir. Build ayni lockfile hash'iyle calisir; semver araligi daha yeni bir paketi sessizce cekemez.
4. **Derleme:** `tsc` ve hedef Expo export izolasyonlu workerde calisir. Import cozumleme, asset referanslari ve Metro bundle basarisi zorunludur.
5. **Kaynak limitleri:** Bundle boyutu, dependency sayisi, build suresi ve bellek icin kotalar uygulanir.
6. **Self-repair:** Derleme veya politika hatasi satir/kolon bilgisiyle ayni agent session'ina geri verilir. Deneme sayisi sinirlidir.

`--ignore-scripts` install sirasindaki lifecycle scriptlerini azaltir, ancak paketin bundle icindeki JavaScript'ini guvenli yapmaz. Bu nedenle paket kaynagi, lisans, zafiyet ve provenance kontrolleri build altyapisinin politikasidir; istemci tarafindaki kod icin mutlak sandbox iddiasi yoktur.

## 7. Build ve OTA

Build worker sadece immutable girdilerle calisir:

```text
{ shellCommit, snapshotId, runtimeVersion, dependencyLockHash }
```

1. Shell belirtilen git commit'inden checkout edilir.
2. `user-app` belirtilen snapshot'tan materialize edilir.
3. Kilitli dependency graph kurulur ve Expo export calisir.
4. Bundle ve asset hash'leriyle update manifesti uretilir.
5. Manifest, kimligi dogrulanmis kullanici ve uyumlu `runtimeVersion` icin custom Expo Updates endpoint'inde yayinlanir.

Sunucu kullaniciyi istemcinin gonderdigi serbest `x-user-id` degerinden degil, dogrulanmis access token'dan cikarir. Bundle ve asset URL'leri yetkilendirilmis erisim veya kisa omurlu imzali URL kullanir. RuntimeVersion uyusmazsa update verilmez.

## 8. Core/Shell Guncellemeleri

Shell veya native binary degistiginde mevcut kullanici snapshot'lari yeni shell commit'iyle otomatik olarak "uyumlu" sayilmaz.

- Degismeyen runtimeVersion icin her aktif snapshot yeni shell commit'iyle yeniden build edilip smoke testten gecirilir.
- Yeni runtimeVersion gerekiyorsa yeni native binary yayinlanir; her kullanici snapshot'i bu runtime icin yeniden build edilir.
- Uyumlu olmayan snapshot build'i basarisiz olursa aktif eski binary/snapshot ciftinde kalir ve kullaniciya acik hata durumu gosterilir.

Bu nedenle shell public import/API yuzeyini kucuk tutmak gerekir. User-app ile shell arasindaki tek zorunlu entegrasyon `UserApp` entry point'i, tema/guvenli alan baglami ve telemetry hook'laridir.

## 9. Riskler ve Operasyonel Sonuclar

- Kullanici basina bundle oldugu icin build maliyeti ve kuyruk yonetimi urunun temel maliyetidir.
- Agent'in serbest kaynak kodu degistirmesi runtime davranisini onceden sinirlamaz; telemetry, crash oranlari, timeout ve hizli rollback zorunludur.
- OTA ile native kod degisimi yapilamaz. Siklikla istenen native yetenekler sonraki binary release planina alinmalidir.
- App Store kurallari, kullanicinin aninda kod uretilmis deneyim almasi senaryosunda dikkatle degerlendirilmelidir.
- Baslangicta lazy-loading varsayilmaz; bundle boyutu icin kota konur. Metro/Expo'nin hedef surumdeki chunking davranisi ayrica prototip ile kanitlanmadan urun varsayimi yapilmaz.
