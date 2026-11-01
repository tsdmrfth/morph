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
export MORPH_HEAD_SHELL_COMMIT=<mobile-shell-commit>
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
- Bootstrap ve gerçek HTTPS request → SDK → validation → build → EAS kabul
  kayıtları yayın tamamlandığında bu dokümana ve HANDOFF'a eklenecektir.
