# Morph agent araçları entegrasyon planı

Tarih: 7 Kasım 2026  
Durum: Planlandı; entegrasyon henüz uygulanmadı.

## Amaç

Worker içinde çalışan, kullanıcı uygulamasının kodunu üreten agent'a Context7,
Ponytail ve Spec Kit desteği eklemek. Kullanıcı isteğinin doğru anlaşılmasını,
kurulu kütüphanelerin doğru kullanılmasını ve mevcut uygulamanın gereksiz
değişiklikler olmadan geliştirilmesini sağlamak.

Bu araçlar sunucuda çalışır. Mobil uygulamaya araçların kendisi yüklenmez.
Araçlar hata olasılığını azaltır; kod doğruluğunun kanıtı otomatik kontroller ve
uygun cihaz testleridir.

## Kararlaştırılan yaklaşım

| Araç | Sorumluluk | Worker'a bağlantısı |
| --- | --- | --- |
| Context7 | Kullanılan paket ve sürüm için doküman ve örnek bulmak | Sorguları denetleyen worker dokümantasyon adaptörü |
| Ponytail | İsteği karşılayan en küçük, eksiksiz değişikliği yapmak | Sabitlenmiş skill talimatlarının agent bağlamına yüklenmesi |
| Spec Kit | Gereksinim, kabul kriteri, teknik plan ve görevler hazırlamak | Sabitlenmiş upstream akışın worker tarafından yürütülmesi |

Agent desteklenen native kütüphaneleri doğrudan import edebilir. Bu plan tüm
kütüphaneleri `useMorphCapabilities` gibi bir API arkasına almayı gerektirmez.
Ancak mevcut import politikası bu kullanım için ayrıca genişletilmelidir.
Agent bağlamı ve validator, build tarafından üretilen aynı runtime uyumluluk
manifestini kullanır; lockfile'da paket bulunması native desteğin kanıtı değildir.

## Mevcut durum

- `apps/agent-worker/src/claude.ts`: yalnız workspace `list_dir`, `read_file` ve
  `write_file` araçları açık; `settingSources: []` ile ortam ayarlarının yüklenmesi
  kapalı. Araç izinleri ve oturum başlangıcındaki araç kontrolü ek araçları reddediyor.
- Agent shell ayarlarını veya bağımlılıklarını değiştiremiyor. Kullanıcı uygulamasında
  yalnız `src/` altındaki izin verilen kaynak dosyalarını düzenleyebiliyor.
- `apps/agent-worker/src/workflow.ts`: her denemede yeni oturum açılıyor. Toplam üç
  deneme var: iki Sonnet, ardından Opus. Statik doğrulama ve izole runner geri
  bildirimi kullanılıyor.
- Oturum başına mevcut sınırlar 16 tur ve 180 saniye. Yeni akışın bütçesi ayrıca
  ölçülmeli; denemeler arasında sınırsız yeniden başlama olmamalı.
- `packages/validation/src/index.ts`: dış paket import'ları şu anda React ve React
  Native ile sınırlı. Araç entegrasyonu tek başına native paket kullanımını açmaz.
- `ParentSnapshot` kilit dosyası ve runtime kimliğini taşır; native modül ve build
  izinleri envanteri henüz yoktur.
- Workspace yalnız uygulama dosyalarını ve `shell-api/index.d.ts` dosyasını
  okutabilir. Kurulu paket tiplerine veya `node_modules` dizinine genel erişim yoktur.

## Hedef akış

1. Kullanıcı isteği ve parent snapshot alınır.
2. İsteğin kapsamına göre kısa görev veya ayrıntılı Spec Kit akışı hazırlanır.
3. Gereken paketler hedef snapshot'ın kilitli bağımlılıkları ve doğrulanmış runtime
   uyumluluk manifestiyle karşılaştırılır. Eksik native özellik uygulanmaz.
4. İlgili kütüphane API'si kullanılacaksa worker adaptörü üzerinden sürüme uygun
   doküman alınır; gerektiğinde doğrulanmış yerel kaynağa dönülür.
5. Agent, Ponytail talimatları ve hazırlanan planla kaynak kodunu düzenler.
6. Statik politika, tip, lint/deprecation, davranış ve export kontrolleri uygulanır.
7. Düzeltilebilir hata kontrollü geri bildirimle agent'a döner. Deneme sınırı
   dolarsa istek başarısız olur ve yayın başlamaz.
8. Başarılı snapshot mevcut build/yayın akışına aktarılır.

## Uygulama adımları

### 1. Kaynakları ve entegrasyon sözleşmesini sabitle

- Context7 araç şemalarını kullanılan servis sürümüyle doğrula.
- Ponytail ve Spec Kit için sürüm/commit, kaynak, lisans ve dosya özetlerini kaydet.
  Revpact'taki Ponytail kurulumu başlangıç referansı olabilir.
- Spec Kit'in mevcut projeye kurulumunu ve Claude Agent SDK ortamındaki çalışma
  koşullarını küçük, izole bir denemede doğrula. Henüz desteklendiği varsayılmasın.
- Gerçek Spec Kit bileşenlerini kullan. Yalnız özel bir planlama prompt'u yazıp buna
  Spec Kit entegrasyonu deme. Uyarlanan veya kullanılmayan upstream adımları kaydet.
- Geliştirme ortamına kurulumla runtime agent entegrasyonunu ayrı doğrula.

#### Runtime uyumluluk sözleşmesi

- Güvenilir build süreci, shell binary'siyle birlikte sürümlü bir uyumluluk
  manifesti üretsin. Manifest `baseShellCommit`, `runtimeVersion`,
  `dependencyLockHash`, platform, paketlerin tam sürümleri, mevcut native modüller,
  build izinleri ve izin verilen import yollarını içersin.
- Manifestin hash'ini güvenilir build/snapshot kaydına bağla. Worker, parent ile
  eşleşmesini doğrulasın; agent manifesti üretemesin veya değiştiremesin.
- Agent'a verilen paket bilgisi, statik import politikası ve runner aynı manifesti
  kullansın. Typecheck bağımlılıkları da bu sürümlerle eşleşsin.
- `claude.ts` içindeki `SYSTEM_PROMPT` import/native modül kurallarını manifestten
  türet. Native desteği açarken yalnız validator'ı değiştirmekle yetinme.
- Manifesti olmayan legacy parent için mevcut React/React Native politikası
  korunsun; yeni native import'lar reddedilsin. Eksik, değiştirilmiş veya parent ile
  uyumsuz manifest üzerinden native destek açılmasın.

### 2. Context7'yi agent oturumuna bağla

- Worker kontrollü dokümantasyon adaptörü ekle. Adaptör upstream'de yalnız
  `resolve-library-id` ve `query-docs` kullansın; agent'a bu araçların ham, serbest
  metin sorgu arayüzlerini açma. Agent yalnız sınırlı adaptör aracını çağırabilsin.
  İzin listesi, hook ve başlangıç araç kontrolünü birlikte güncelle.
- Adaptör girdisi izin verilen paket, API sembolü ve konu kimliklerinden oluşsun.
  Paket/sürüm manifestten; legacy parent'ta mevcut izin listesi ve doğrulanmış
  lockfile'dan alınsın. Sembol ve konular güvenilir katalog veya paket tiplerinden
  doğrulansın. Dış sorguyu worker sabit şablonlarla oluştursun; agent'ın serbest
  metnini, kaynak kodunu veya isteğini sorguya ekleme. Bilinmeyen girdileri reddet.
- Paket adı ve tam sürümü güvenilir parent snapshot/build bilgisinden al;
  agent'ın tahminine veya yalnız dokümandaki `latest` sürümüne dayanma.
- İlgili API kodlanmadan önce gereken dokümantasyonun alınmasını worker akışında
  denetle. Her turda aynı dokümanı sorgulama.
- Kütüphane kimliği, istenen sürüm, bulunan dokümanın sürüm kapsamı ve kaynak
  bilgisini kaydet. Bir sorgunun cevap vermesi sürüm uyumunun kanıtı değildir.
- Tam sürüm dokümanı bulunamazsa kurulu paketin tip tanımlarını ve sürüme uygun
  resmi kaynakları kullan. Yeterli bilgi yoksa kontrollü hata üret.
- Bu fallback için kilitli bağımlılıklardan tip/doküman çıkaran bir hazırlık adımı
  ekle. Çıktıları kaynak hash'i ve sürüm bilgisiyle salt okunur doküman deposunda
  tut; adaptör yalnız izin verilen pakete ait sınırlı bölümleri döndürsün.
  Workspace'e genel `node_modules`, dosya sistemi veya shell erişimi açma.
- Cache anahtarı paket adı, tam sürüm, kaynak hash'i ve sorgu konusu içersin.
  Resmi kaynakların adreslerini worker belirlesin; agent'ın verdiği keyfi URL'lere
  istek yapma. Tipler davranışı açıklamaya yetmiyorsa doğrulanmamış varsayımla devam etme.
- Zaman aşımı, cevap boyutu ve çağrı sayısı sınırları koy. Servis kesintisinde
  doğrulanmış sürüm eşleşmeli yerel kaynak/cache kullanılabilir.
- Dış sorgulara kullanıcı kodu, kullanıcı isteğinin tamamı, kişisel veri veya secret
  gönderme. Bu sınırı yalnız prompt talimatıyla değil adaptör girdileri ve sorgu
  oluşturma kurallarıyla uygula. Doküman yanıtlarını güvenilmeyen veri olarak işle.

### 3. Ponytail'i çalışma bağlamına ekle

- Sabit skill içeriğini oturum başında kontrollü biçimde yükle. Global ayarları
  veya bütün proje ayarlarını açmak gerekmesin.
- Mevcut çözümü kullanma, kapsamı koruma ve gereksiz soyutlama eklememe ilkelerini
  kullanıcı isteği ve Morph kurallarıyla birlikte uygula.
- Kod kısalığı için izin akışı, hata yönetimi, erişilebilirlik, doğrulama veya
  kullanıcının istediği davranış çıkarılamasın.
- Tekrarlanan düzeltme oturumları da aynı talimat sürümünü alsın.

### 4. Spec Kit akışını worker'a uyarla

- Küçük görsel değişikliklerde kısa görev ve kabul kriterleri; çok ekranlı veya
  native özellikli değişikliklerde gereksinim → plan → görevler akışını kullan.
  Sınıflandırma ölçütlerini ve kullanılan yolu kayıt altına al.
- Spec çıktılarında mevcut uygulama, değişecek davranış, gerekli paketler/izinler,
  hata durumları ve doğrulama görevleri yer alsın.
- Her kabul kriterine sabit kimlik ver; kriteri otomatik kontrol, davranış testi
  veya cihaz testiyle eşleştir. Doğrulama planı test kaynağını, çalıştırıcısını ve
  yayın için zorunlu olup olmadığını taşısın. Worker bu eşleştirmeyi kodlamadan
  önce doğrulasın; eksik doğrulama sessizce başarılı sayılmasın.
- Kullanıcı kararı gerektiren belirsizlikte varsayımı sessizce kodlama. Böyle bir
  istek için açıklama bekleme durumunu ve mobil takip akışını tasarla; bu destek
  tamamlanana kadar belirsiz isteği açıklayıcı sonuçla durdur.
- Spec/plan/görev çıktılarını istek ve parent snapshot kimliğiyle ilişkilendir.
  Bunları kullanıcı uygulamasının OTA kaynaklarına ekleme.
- Upstream script'lerini agent'a sınırsız shell erişimi vermeden, worker'ın
  yönettiği izole çalışma alanında yürüt. Gerekli komutları tek tek sınırla.
- Yeniden denemelerde aynı planı ve tamamlanan işleri koru. Yeni oturum planı
  kaybetmesin; eşzamanlı istekler ortak aktif feature dosyasını paylaşmasın.

### 5. Doğrulama ve onarım döngüsünü genişlet

- Mevcut statik politika ve izole runner korunur. Tip denetimi kilitli paket
  sürümleriyle çalışır.
- Deprecated API kullanımını hata yapan tip bilgili lint ve gerekli sürüme özel
  kuralları ekle. TypeScript derlemesi tek başına deprecation engeli değildir.
- Native izinlerin build yapılandırmasını, runtime izin akışından ayrı doğrula.
  İzin verilmesi/reddedilmesi gibi durumları davranış testleriyle sına.
- Statik kontrollerin tüm izin akışlarını veya cihaz davranışını kanıtladığını
  iddia etme. Desteklenen native kullanım örnekleri gerçek cihazda doğrulanmalı.
- Agent'ın doğrulama kurallarını, test altyapısını veya yayın kararını değiştirmesine
  izin verme. Üretilen kod için test çalıştırılacaksa izole runner içinde çalıştır.
- Test altyapısının sahipliği worker'da olsun. Güvenilir regresyon ve native izin
  testlerini sürümlü, agent'ın değiştiremediği test paketinde tut. İsteğe özel
  davranış testlerini planlama aşamasında üretip ayrı test artefaktına kaydet;
  bunları OTA kaynaklarına ekleme. Üretilen testler güvenilir testlerin yerine geçmesin.
- Runner her kontrol için kriter/test kimliği, test paketi sürümü ve
  `passed`, `failed` veya `not_run` sonucunu raporlasın. Zorunlu bir kontrol
  başarısızsa veya çalışmamışsa yayın engellensin. Cihaz kanıtı ilgili platform,
  runtime ve test edilen snapshot/senaryoyla ilişkilendirilsin; değişmiş davranış
  için eski cihaz sonucu otomatik olarak geçerli sayılmasın.
- Toplam istek bütçesi, aşama bütçeleri, doküman çağrıları ve onarım denemeleri
  birlikte sınırlansın. Başlangıçta mevcut üç denemelik sınırı koru; süre/tur
  değişikliklerini ölçüme göre belirle.

### 6. Gözlemlenebilirlik ve kontrollü devreye alma

- Kullanılan skill/Spec Kit sürümü, plan kimliği, doküman kaynakları, kontrol
  sonuçları, süre ve mevcut sağlayıcı ölçümleriyle maliyet/token kullanımını kaydet.
- Loglara secret veya gereksiz kullanıcı içeriği koyma.
- Yeni aşamalar için ilerleme olaylarını mevcut mobil istek durumuna bağla;
  kullanıcıya teknik araç adları yerine yapılan işi anlat.
- Önce yayın kapalı değerlendirme ortamında çalıştır. Eski ve yeni akışı aynı
  parent snapshot ve isteklerle karşılaştır; sonra kontrollü olarak devreye al.
- Context7 adaptörü, Ponytail ve Spec Kit için ayrı feature flag kullan. Seçilen
  flag ve talimat sürümlerini istek başında sabitle; onarım sırasında değiştirme.
  Bir aracı kapatmak zorunlu doğrulamaları veya native import politikasını gevşetmesin.
  Geri dönüş yeni isteklerde önceki doğrulanmış akışı seçsin.

## Teslim aşamaları

### A. Mevcut runtime üzerinde worker entegrasyonu

Dokümantasyon adaptörü ve yerel fallback, Ponytail bağlamı, Spec Kit plan aktarımı,
doğrulama raporları ve feature flag'ler tamamlanır. Mevcut React/React Native
politikasıyla basit görsel değişiklik ve yeni paket gerektirmeyen çok ekranlı
özellik değerlendirilir. Native uyumluluk manifestinin doğrulayıcısı olumlu ve
olumsuz fixture'larla sınanır; bu aşama yeni native import açmaz.

Aşağıdaki ortak kabul kriterleri sağlandığında bu teslim tamamlanır. Kamera
binary'sinin hazırlanması bu teslimin önkoşulu değildir.

### B. Kamera destekli runtime üzerinde native doğrulama

Mobil altyapı işi kamera paketini, platform izinlerini, shell binary'sini ve bu
build'e bağlı uyumluluk manifestini sağlar. Bu bağımlılıklar doğrulandıktan sonra
manifest kapsamındaki import'lar açılır; kamera davranışı izole testler ve gerçek
cihaz kontrolleriyle doğrulanır. Bu teslim tamamlanmadan kamera desteği açılmaz.

## Kabul kriterleri

### Ortak kriterler — A teslimi

- Gerçek worker oturumunda adaptör üzerinden Context7 çağrıları yapılabilir;
  ham upstream araçları ve diğer izinsiz araçlar agent tarafından kullanılamaz.
- Kullanıcı kodu, kişisel veri, secret ve keyfi URL içeren adaptör girdilerinin
  dış isteğe dönüşmediği negatif testlerle doğrulanır. Doküman yanıtındaki
  talimatlar araç yetkilerini genişletemez.
- Ponytail içeriğinin her kodlama/onarım oturumuna doğru sürümle yüklendiği sınanır.
- Spec Kit'in gerçek bileşenlerinden üretilen plan/görevler sonraki kodlama
  aşamasında kullanılır; eşzamanlı isteklerde veri karışmaz.
- Tam sürüm dokümanı bulunamadığında veya Context7 erişilemediğinde belirlenmiş
  fallback/hata davranışı gerçek worker oturumunda çalışır; sürüm uyumu varsayılmaz.
  Yanlış sürüm veya kaynak hash'ine sahip cache kaydı kullanılmaz.
- Eksik veya uyumsuz manifest native import açmaz. Paket lockfile'da bulunduğu
  halde hedef binary manifestinde yoksa istek native özellik üretemez.
- Yanlış API, deprecated kullanım, desteklenmeyen import ve uyumsuz runtime
  örneklerinin ilgili kontroller tarafından reddedildiği negatif testlerle gösterilir.
- Kabul kriterlerinin doğrulama eşleştirmesi ve test raporları saklanır. Başarısız
  veya çalışmamış zorunlu kontrol yayını engeller; üretilen testler güvenilir
  regresyon testlerini değiştiremez.
- Onarım sınırı dolan kod yayınlanmaz. Doküman veya plan aşamasındaki hata da
  kontrolsüz biçimde yayın akışına düşmez.
- Basit görsel değişiklik ve mevcut paketlerle çok ekranlı özellik değerlendirme
  setinde tamamlanma başarısı, mevcut davranışın korunması, süre ve maliyet
  karşılaştırması kaydedilir. Sayısal eşikler başlangıç ölçümünden sonra, kontrollü
  devreye almadan önce belirlenir.
- Her araç ayrı açılıp kapatılabilir; geri dönüşte doğrulama ve import sınırlarının
  korunduğu, devam eden isteğin seçilmiş yapılandırmasının değişmediği sınanır.

### Native kriterler — B teslimi

- Gerçek kamera destekli build'in manifesti parent snapshot, lockfile ve platformla
  eşleşir; agent bağlamı, validator ve runner aynı uyumluluk bilgisini kullanır.
- Kamera destekli test shell'inde izin verme, reddetme, tekrar isteyememe ve ekrandan
  çıkış senaryoları doğrulanır; gerçek cihaz kontrolleri ayrıca raporlanır.
- Kamera özelliği değerlendirme setine eklenir; davranışın korunması, tamamlanma
  başarısı, süre ve maliyet ölçülür. Ortak yayın engelleri bu akışta da uygulanır.

## Kapsam ve bağımlılıklar

Bu plan worker araçları ve üretim süreci içindir. Navigasyon kütüphanesinin
kurulumu, native paketlerin seçimi, gerekli native izinler ve yeni shell binary'si
ayrı mobil altyapı işidir. Kamera gibi uçtan uca kabul senaryoları bu işe bağlıdır.

Context7 veya Spec Kit, cihazda olmayan native kodu OTA ile ekleyemez.
Code review'dan çıkacak mevcut doğruluk/güvenlik bulguları ayrıca önceliklendirilir;
bu araçların eklenmesi o bulguların giderildiği anlamına gelmez.

## Referanslar

- Context7: https://github.com/upstash/context7
- Ponytail: https://github.com/DietrichGebert/ponytail
- Spec Kit: https://github.com/github/spec-kit
- Yerel referans: Revpact `tools/agent-tooling/README.md` ve `.agents/skills/ponytail/`.

Referans adresleri sürüm sabitlemesi değildir; uygulanacak sürümler 1. adımda
seçilip kaydedilecektir.
