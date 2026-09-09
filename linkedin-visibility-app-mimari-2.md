# Sprout — Mimari Doküman

## 1. Proje Özeti

Deneysel bir mobil uygulama: başlangıçta tamamen boş, tek bir input aracılığıyla kullanıcı "hangi özelliği istediğini" yazıyor, bir kodlama agent'ı bu özelliği gerçek kod olarak üretip uygulamaya ekliyor. Teknik mimarinin özü feature-agnostik: kullanıcı tarafından yönlendirilen, kendi kendini genişleten bir mobil uygulama.

**Temel gereksinimler:**
- Mobil (React Native / Expo, TypeScript)
- Çok kullanıcılı — her kullanıcı kendi feature setini oluşturur, kullanıcılar birbirinin feature'larını görmez
- Agent gerçek RN kodu yazar (runtime injection/eval değil, gerçek build sürecinden geçer)
- Native binary'ye dokunmadan (App Store review'a girmeden) yeni feature'lar dağıtılabilmeli

## 2. Genel Mimari

```
[Kullanıcı input] → [Agent] → [Validasyon + self-repair] → [Branch commit] 
   → [Build server: core + user features] → [Custom OTA] → [Kullanıcı cihazı]
```

### 3.1 Kod organizasyonu (tek repo, tek main branch)

```
repo/
├── core/                      ← paylaşılan runtime: render motoru, auth, navigation shell
│                                 SADECE CI/geliştirici değiştirir, agent asla dokunmaz
├── features/
│   ├── {userId}/
│   │   ├── {featureId}/       ← agent'ın ürettiği izole kod
│   │   │   └── index.ts       ← sabit export şekli (component + manifest)
```

- Her kullanıcı, ilk feature isteğini attığı anda main'den fork edilen kendi branch'ini alır.
- Agent kontratı gereği **sadece kendi `features/{userId}/{featureId}/` klasörüne yeni dosya yazar**, mevcut hiçbir dosyaya (özellikle `core/` ve routing/registry dosyalarına) dokunmaz.
- Bu kural, branch mimarisinin ayakta kalmasının önkoşulu: agent ve core hiçbir zaman aynı dosyada çakışmadığı için main→user-branch rebase'leri neredeyse her zaman conflict-free olur.

### 3.2 Neden branch-per-user (ama izole klasörle)

- Git branch'leri ucuz — binlerce branch tutmak git için sorun değil.
- Her kullanıcının branch'i main'den düzenli olarak rebase edilir → core'daki güvenlik yamaları/bugfix'ler otomatik yayılır.
- Kullanıcı A'nın branch'i asla B'nin branch'iyle merge olmaz — izolasyon git seviyesinde garanti altında.

## 3. Agent Coding Loop

1. **Kullanıcı input'u** → backend, Claude API'ye şu context ile gider:
   - Sabit component kontratı (props interface, izinli import listesi, storage namespace kuralı)
   - Kullanıcının mevcut feature listesi (çakışma/duplicate önlemek için)
2. **Agent tek bir izole component üretir** — `features/{userId}/{featureId}/` altına yeni dosya(lar).

### 4.1 Component kontratı (zorunlu, agent'a sabit context olarak verilir)

- Sabit props interface (örn. `{ user: LinkedInProfile }`)
- Sadece whitelisted import'lar (React + belirlenmiş kütüphane seti)
- AsyncStorage erişimi zorunlu namespace ile: `user_{userId}_feature_{featureId}_*`
- Sabit export şekli — build script'in registry'ye otomatik ekleyebilmesi için (manifest.json veya sabit isimli `index.ts` export'u: `{ title, component }`)
- **Agent hiçbir zaman paylaşılan/core dosyaya yazmaz veya değiştirmez**

## 4. Validasyon ve Self-Repair Loop

İki katmanlı, art arda çalışan kontrol:

**1) Statik analiz (kurallar bazlı, LLM çağrısı yok, milisaniyeler sürer)**
- İzin verilmeyen import var mı? (`react-native-fs`, `child_process`, whitelist dışı network client)
- `eval`, dinamik `require`, whitelist dışı domain'e network çağrısı var mı?
- Agent kontrat dışı bir dosyaya dokunmuş mu? (`App.tsx`, `navigation/index.ts` vb. — kritik kontrol)
- AsyncStorage key'leri doğru namespace'i kullanıyor mu?

**2) Tip/derleme kontrolü (esbuild veya Metro transformer, izole ortamda)**
- Syntax valid mi, TypeScript tipleri tutarlı mı, importlar çözülüyor mu — tam build değil, hızlı "derlenebilir mi" testi.

**3) Self-repair loop**
- Herhangi bir kontrol başarısız olursa, hata mesajı (satır/kolon bilgisiyle) agent'a yeni prompt olarak geri gönderilir: "Ürettiğin kod şu hatayı verdi: [hata]. Aynı kontrata uyarak düzelt."
- Sabit deneme limiti (2-3 deneme). Limit aşılırsa feature `failed` status'üyle DB'ye yazılır, kullanıcıya bilgi verilir.

Statik analiz derleme kontrolünden **önce** çalışır çünkü kontrat ihlalleri (yasak import, core dosyaya dokunma) sözdizimsel olarak geçerli kod olabilir — derleme testi bunu yakalamaz.

## 5. Build Server — core + kullanıcı feature'larının birleştirilmesi

1. **Checkout:** `core/` main'den, `features/{userId}/` o kullanıcının branch'inden aynı geçici build dizinine çekilir (yollar çakışmadığı için basit birleştirme).
2. **Registry üretimi:** Build script, `features/{userId}/` altındaki her feature klasöründeki manifest/export'u tarayarak `generated/feature-registry.ts` dosyasını **her build'de sıfırdan, deterministik olarak** üretir. Bu dosyaya agent asla dokunmaz — feature'ı uygulamaya "bağlama" işi tamamen build script'in sorumluluğu.
3. **Derleme:** Birleşmiş dizin normal Metro/Expo export sürecinden geçer, çıkan bundle `runtimeVersion` bilgisiyle etiketlenir (native binary uyumu için).
4. **Publish:** Bundle, custom OTA server storage'ına yüklenir; kullanıcının `branch + runtimeVersion` kombinasyonuna karşılık gelen manifest kaydı güncellenir.

## 6. Dağıtım — Custom OTA (Expo Updates protokolüne uyumlu)

- **Standart EAS Update kullanılamaz** çünkü tek channel'a bağlı tüm cihazlar aynı bundle'ı indirir — kullanıcıya özel bundle yoktur.
- **Branch bazlı EAS Update fetch de uygun değil** — branch, ortam ayrımı (staging/prod) için tasarlanmış, kullanıcı başına binlerce branch pratik değil.
- **Çözüm:** Kendi custom Updates server'ını yaz, ama cihaz tarafı `expo-updates` native modülünün beklediği protokole uy:
  1. Cihaz açılışta manifest ister; header'larda `expo-runtime-version`, `expo-channel-name` + custom `x-user-id` (auth token'dan) gönderilir.
  2. Server `x-user-id` ile kullanıcıyı, `expo-runtime-version` ile uyumlu bundle'ı çözer. **RuntimeVersion uyuşmazlığı sessizce update'i geçersiz kılar** — bu kontrol build pipeline'ına baştan dahil edilmeli.
  3. Uygun manifest (bundle URL, hash, asset listesi) döner; cihaz indirir, hash doğrular.
  4. **Aktivasyon varsayılan olarak bir sonraki restart'ta olur.** Deneysel akışta kullanıcı feature isteği attıktan sonra sonucu hemen görmek isteyeceği için, publish tamamlandığında backend'den cihaza push/WebSocket sinyali + `Updates.checkForUpdateAsync()` + `Updates.reloadAsync()` ile aktif tetikleme önerilir.

## 7. Çok Kullanıcılı İzolasyon — Özet

| Katman | İzolasyon mekanizması |
|---|---|
| Kaynak kod | Kullanıcı başına branch, izole `features/{userId}/` klasörü |
| Build/bundle | Her kullanıcı için ayrı build: `core + o kullanıcının feature'ları` |
| Dağıtım | Custom OTA, `x-user-id` header'ına göre doğru bundle'ı serve eder |
| Runtime storage | AsyncStorage namespace kuralı: `user_{userId}_feature_{featureId}_*` |
| Veri/DB (feature metadata) | `userId` filtresi + RLS (Row Level Security, örn. Supabase) |

## 8. Açık Riskler / Sonraki Adımlar

- **App Store 2.5.2 kuralı:** JS-only OTA güncellemeler genelde kabul edilir (framework'ün standart kullanımı), ama "kullanıcı istediği her şeyi kodlatıp anında deploy etme" senaryosu agresif bir kullanım sayılabilir. Deneysel/TestFlight aşamasında risk yok; public release'e geçerken gündeme gelir.
- **Bundle şişmesi (uzun vadede):** `core/` + tek kullanıcının feature'ları modeliyle her kullanıcının bundle'ı kendi feature sayısıyla orantılı büyür — bu, "herkesin tüm feature'ları indirmesi" sorununu (tek bundle yaklaşımı) çözer, ama bir kullanıcının çok sayıda feature'ı olursa (örn. 50+) o kullanıcının kendi bundle'ı da büyür. Gerekirse lazy-loading (feature bazlı ayrı chunk) sonraki adım olabilir.
- **RuntimeVersion yönetimi:** Native binary güncellendiğinde tüm aktif kullanıcı branch'lerinin yeni runtimeVersion ile yeniden build edilmesi gerekir — bu süreç otomatikleştirilmeli.
- **Self-repair loop maliyeti:** Deneme limiti ve maliyet/gecikme dengesi production'da izlenmeli.
