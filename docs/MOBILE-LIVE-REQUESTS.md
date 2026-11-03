# Mobil istek, canlı log ve EAS yayın zinciri

2 Kasım 2026. Kullanıcı EAS yayınını, canlı agent loglarını ve commit'i açıkça
istedi. Fly.io deployment yapılmaz; tek kişilik yerel controller/worker kullanılır.

Telefon paneli Supabase session token'ını HTTPS backend'e gönderir. Cihazın gerçek
`Updates.updateId` kimliği, EAS head'in başarılı published build kaydıyla eşleşir;
group ID ile update ID karıştırılmaz. Stale cihaz 409 alır ve önce güncelleme yapar.
Backend yayın kabulü yalnız `MORPH_ALLOW_PUBLISH=1` ile açıktır; ayrıca istek
`publish:true` taşımalıdır. Eski validation-only kabulün davranışı korunur.

`request_events` kullanıcıya ait append-only olay geçmişidir. SDK hook'ları model
ve allowlist'teki tool çağrıları için sabit event kodları üretir; prompt, tool
argümanı, kaynak byte'ı, provider metni, credential veya gizli düşünce loglanmaz.
Agent denemesi, kaynak okuma/yazma, statik kontrol, compiler onarımı, runner export,
snapshot saklama ve yayın aşamaları görülebilir. Panel saniyede bir artan cursor
ile owner-scoped event endpoint'ini okur; log kaybolmadan yeniden bağlanır. Bu
token akışı/SSE değildir. Son request ID ve backend URL owner başına cihazda
saklanır; çıkış/kullanıcı değişiminde eski kullanıcının logları gösterilmez.

`finish_agent_job` publish isteyen request için build ve job'ı atomik oluşturur;
agent job biterken request `publishing` kalır. Kullanıcı/channel kilidi build
success/failure veya publication reconciliation sonuna kadar tutulur. Belirsiz
EAS sonucu `reconcile_required` olur ve yeni istekleri engeller. Geçerli snapshot
tek başına aktif sürüm sayılmaz. Event ve durum RLS/RPC izinleri yeni migration'da:
`20261102010000_request_publish_events.sql`.

Yeni mobil shell eski S0 commit/lock girdilerini değiştirmez. Önce kod commitlenir,
committed seed yeni snapshot olarak saklanır ve mevcut build worker ile yayınlanır.
Worker yeni export'un native manifest hash'ini önceki published binary girdileriyle
karşılaştırmadan yayın başlatmaz. Agent kaynak yürütümü ağ kapalı runner'da kalır;
publisher sadece doğrulanmış byte'ları alır. Runtime hâlâ `morph-sdk58-v2`; adapter
uygulaması yoktur.

## Yerel servisler

```bash
export PATH=/private/tmp/sprout-node/node_modules/node/bin:$PATH
export MORPH_HEAD_SHELL_COMMIT=f3f139b07ac533146c8cb42a23845f8695fd446c
MORPH_ALLOW_PUBLISH=1 pnpm agent-backend serve
AGENT_AUTH_MODE=subscription pnpm agent-backend poll --local-subscription
/private/tmp/morph-cloudflared/cloudflared tunnel --url http://127.0.0.1:3000 --no-autoupdate
```

[Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
sadece geçici telefon test erişimidir. URL süreç durunca geçersiz olur; Mac,
backend, worker, Docker ve tünel açık kalmalıdır. Backend loopback'te dinler ve
bütün uygulama endpoint'leri Supabase bearer auth ister. Bu bir Fly.io/production
deployment veya genel subscription servisi değildir.

Telefonda önce yeni OTA'yı indirip yeniden başlat; Morph panelinde HTTPS adresini
yapıştır, kendi test hesabınla giriş yap ve istek gönder. Agent çalışması ve yayın
logları panelde görünür. İş tamamlandıktan sonra güncellemeyi kontrol et ve yeniden
başlat. Cihaz cold restart/etkileşim kabulü kullanıcı tarafından ayrıca doğrulanır.

## Doğrulama

- Yerel gerçek PostgreSQL: atomik agent/build handoff, build sırasında ikinci
  istek/rollback reddi, belirsiz yayında kilidin korunması ve reconcile ile kapanma.
- API: kullanıcı sınırı, stale update ID, server-side publish opt-in ve event cursor.
- Mobil: authenticated publish isteği/log gösterimi, HTTPS zorunluluğu ve mevcut
  oturum/error-boundary testleri.
- Gerçek HTTPS request → SDK → validation → build → EAS kabulü geçti.
  Bootstrap: [kanıt](mobile-shell-bootstrap-evidence.json).
  Canlı log/yayın/readback: [kanıt](mobile-publish-evidence.json).
  Son update `01a1991c-8c37-7500-87e5-61983f8432e4`, group `225689ac-03b5-4b15-8c57-44eb0dc7713a`.
  Fiziksel cihaz kabulü kullanıcıyla ayrıca yapılacaktır.

## Bu oturumdaki test adresi

`https://press-paid-went-soundtrack.trycloudflare.com`

Bu URL, eski tünel 530 döndükten sonra kullanıcının açık onayıyla yeniden
açıldı. API/consumer yeni trusted shell `4ef132d` ile yeniden başlatıldı.
Telefon panelindeki eski HTTPS adresini bu yeni adresle değiştir.
Bu URL geçicidir. API ve consumer açık bırakıldı; önce yeni OTA'yı indirip yeniden
başlat. İstek kimliği görünene kadar paneli açık tut. Belirsiz yayın için operatör
uzlaştırmasından sonra paneli yeniden açarak son durumu al.

```bash
AGENT_AUTH_MODE=subscription MORPH_ACCEPTANCE_API=https://press-paid-went-soundtrack.trycloudflare.com node scripts/accept-mobile-publish.mjs --local-owner-session
node scripts/verify-agent-backend-hosted.mjs --published
```

İlk komut gerçek model ve yeni EAS yayını oluşturur; ikinci komut mevcut kaydın
hash/terminal durum readback'ini ve beklenen 409 create-only çakışmasını kontrol eder.

## Panel dokunma düzeltmesi — yayınlandı

`4ef132d` native Modal yerine aynı uygulama kökünde açılan panel kullanır.
Ayrı offline simülatör fixture'ında Kapat, yeniden aç, Çıkış yap ve Gönder
handler'ına erişim doğrulandı; dokuz shell testi, typecheck/lint geçti.
İlk otomatik yayın onayı reddi kullanıcının “Evet yayinla” açık onayıyla çözüldü.
Yayınlanan iOS update: `01a19949-36a3-7bd4-9d8a-382a1318a32a`;
group: `00e9b374-ed94-468a-98cf-c2fb78574db1`.
Build/job succeeded; kaynak/lock byte'ları korundu ve native manifest eşleşti.
Kanıt: [mobile-panel-touch-evidence.json](mobile-panel-touch-evidence.json).

Tamamlanan yayının komutu (tekrar çalıştırma):

```bash
export PATH=/private/tmp/sprout-node/node_modules/node/bin:$PATH
node scripts/upgrade-mobile-shell.mjs 4ef132d 225689ac-03b5-4b15-8c57-44eb0dc7713a
```

Bu komut başarılı published build'e eşlenen mevcut kaynakları korur, yeni shell
commit'i için ayrı immutable root seed ve production iOS OTA oluşturur. Eski
snapshot/S0 girdilerini değiştirmez. `docs/mobile-panel-touch-evidence.json`
create-only başlangıç kaydıdır; kısmi/başarısız çalıştırmadan sonra komutu körlemesine
tekrarlama. Önce snapshot/build kimlikleriyle readback ve gerekiyorsa uzlaştırma yap.
Mevcut local consumer atomic claim'i kazanırsa script o build'in sonucunu bekler.

Düğmesiz alım kurulu production uygulamasında simülatörle doğrulandı: native
`EXUpdatesCheckOnLaunch=ALWAYS`, launch wait `0`; update düğmesine basmadan iki
cold restart sonrası yeni update ID çalıştı. Gerçek OTA'da Kapat dokunması geçti,
sayaç görünür kaldı. Telefonda tamamen kapat/aç, indirme için uygulamayı açık tut,
sonra tekrar tamamen kapat/aç. Fiziksel telefon ve yeni istek/yayın kabulü henüz
tamamlanmadı. Mevcut API/consumer eski trusted shell ile EAS head okumaya devam
ediyor; yukarıdaki servis komutları sonraki başlangıç için yeni shell'e pinlidir.

## 2 Kasım akşamı yeniden erişim

CLI yeniden login sonrası 403 kalktı; yerel API/worker yeniden başlatıldı.
Yukarıdaki `press-paid-went-soundtrack` yeni tüneldir. Aktif Merhaba Fatih build'i
`2e29284e-3bc1-487a-b2b1-d2ddec183569`, group
`c298ccd8-1a10-4405-89eb-1e9e322104e9`; eski evidence dosyalarındaki group'ları
son head varsayma. `f3f139b` offline terminal cache/adres düzenleme düzeltmesi
henüz yayınlanmadı, ayrı açık kullanıcı onayı bekleniyor. Mevcut OTA eski isteğin
durumunu alamazken URL'yi kilitleyebilir; çıkış/giriş cache'i silmez.

## Request restore OTA — yayınlandı

Kullanıcının açık onayıyla `f3f139b` yayınlandı. Yeni update
`01a19d6f-396c-7e0d-95e9-918a1ad32bd6`, group `e37950ca-715c-4a42-a972-4e690308644c`,
build `1f7e6974-28fa-404c-8435-c98eb1afb321`, snapshot `0a664c4d-a5ba-4ff2-9e88-052c76a105eb`.
Aktif EAS/build mapping'i kaynak Merhaba Fatih snapshot'ına pinlendi; kaynak/lock
byte'ları ve native manifest hosted readback ile doğrulandı. Eski kayıtlar
korunur. Kanıt: [mobile-request-restore-evidence.json](mobile-request-restore-evidence.json).

Tamamlanan terminal durum ve loglar artık owner cache'inde saklanır. Eski cache'de
terminal durum yoksa backend doğrulaması beklenir; bağlantı hatası “Çalışıyor” diye
gösterilmez. Backend URL pending request sırasında düzenlenebilir. Güncellemeyi
kontrol et/uygula, yeni `press-paid-went-soundtrack` URL'sini gir; eski request
GET'i başarıya dönünce terminal cache kaydedilir. Sonra uygulamayı tamamen kapat/aç
ile tekrar doğrula. Fiziksel cihaz kabulü bekliyor; yerel 10 test/typecheck/lint ve
izole gerçek export/yayın/readback geçti.

## Kalıcı ayrıntılı çalışma kayıtları

Yerel worker artık `.morph/logs/<request-id>.jsonl` dosyasına fsync'li JSONL
kaydeder. Request'e ait agent ve build/publish adımları aynı dosyada birleşir;
her kayıtta runId/pid/sequence, zaman, span ve request/job/build kimlikleri bulunur.
Model denemeleri, SDK mesaj türleri/usage, tool sonuçları/süreleri/dosya hash'leri,
runner ve komut exit/diagnostic kodları, snapshot/yayın ve güvenli hata zinciri
kalıcıdır. Başlangıç/worker olayları `.morph/logs/worker.jsonl`, request'siz
build'ler `build-<build-id>.jsonl` içindedir.

```bash
tail -F .morph/logs/REQUEST_UUID.jsonl
```

REQUEST_UUID yerine panelde görünen gerçek istek kimliğini koy. Dosya yeni istek
worker'a geçtiğinde oluşur; eski başarısız isteğin kaybolmuş ayrıntıları geriye
dönük üretilemez. Bu komut yalnız dosyayı izler; Ctrl+C agent'ı durdurmaz.
Observer script'i yoktur. Loglar Git dışındadır; yeni dosyalar 0600, klasör 0700.
Prompt, source byte'ları, tool argümanı/çıktısı, provider metni, env/credential ve
gizli düşünce loglanmaz. Tanınmayan hata mesajları ham basılmaz. Mevcut mobil
kısa event paneli ayrı şekilde çalışmaya devam eder. Worker log yazamazsa iş
sessizce devam etmez; kalan running claim operatörce kontrol edilmelidir.
