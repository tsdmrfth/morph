# Morph v2 — Faz 3 worker kabulü

**Yerel Faz 3 kabulü tamamlandı — 1 Kasım 2026 (Europe/Istanbul).**
Worker kaynaklı S0 OTA, kontrollü render hatasında fallback/panel erişimi,
republish sonrası iki cold restart ile geri dönüş ve kalıcı EAS → build →
snapshot eşlemesi doğrulandı. Agent entegrasyonu başlatılmadı.

Branch `feat/expo-shell`, başlangıç commit’i `9e99d0e`. Node `24.22.2`, pnpm
`11.6.0`, EAS CLI `27.2.0`, runtime `morph-sdk58-v2`; channel → branch
`production` → `production`. Yayınlar yerel worker girişinden, build/job kuyruğu
üzerinden yapıldı. Linux Docker image, materialization ve gerçek export ayrıca
doğrulandı; Fly.io’ya deploy yapılmadı.

## Sabit kaynak ve yayın geçmişi

Snapshot: `16c06b91-b746-42b2-9643-860699429b83`.
Shell commit: `1110a4b59566544c10d3166e9caa54b242b94f8c`.
Private Storage’da manifest, lockfile ve dört kaynak dosyası bulunur; son
denetimde altı nesnenin ve manifest/lock hash’lerinin doğrulaması tekrar geçti.

| İşlem | Build | EAS group | iOS update |
|---|---|---|---|
| Çalışan S0 | `2f992980-a587-483e-8f0a-81b335a11718` | `144c6d60-ca7b-4ee1-a6f5-da71e3ae4e7e` | `01a19450-4294-7582-a1cf-b596b21c05e5` |
| Kontrollü render hatası | `4355f9c5-966f-4c5f-bb88-f21385bdce31` | `583379f5-0693-46da-9857-f0e6fd364b83` | `01a19457-29c3-7570-96db-a7ba3273686b` |
| Çalışan S0 republish | `23ac25e1-9c4c-4d96-9d0a-39775f437f21` | `d17fa62c-aaa6-4b71-ad7c-05286052fd95` | `01a19459-f9dd-76e2-bfb0-19de2e0e1dfc` |

Üç yayın aynı immutable snapshot’a bağlıdır; kontrollü hata yalnızca build’de
sabitlenen `test_render_failure=true` girdisini kullanır. Republish build’inin
`source_build_id` alanı çalışan S0 build’ine bağlıdır. Kaynak yeniden export
edilmedi; EAS manifestindeki HBC hash’i çalışan build’in hash’iyle birebir eşleşti:
`a997c80b523705e8d080e467c5da41cab8b4e0a344b540751006212ecc8f4ac4`.

Önceki dirty OTA group’u `a7c9e227-c1d9-4fc5-b5fd-45f4d9a46407` ilk yayın
öncesi beklenen head olarak kullanıldı; `1110a4b` S0 snapshot’ına eşlenmedi.

## Cihaz gözlemleri

Kanıt kaynağı, kullanıcının adım adım testteki onayları ve paylaştığı fallback
ekran görüntüsüdür.

1. Kullanıcı çalışan S0’ı panelden indirip uyguladı; S0 ekranını ve
   `01a19450-4294-7582-a1cf-b596b21c05e5` kimliğini doğruladı.
2. Kontrollü hata uygulandı. Ekran görüntüsünde “Uygulama açılamadı”, retry ve
   Morph düğmesi görüldü. Kullanıcı panelin açıldığını ve
   `01a19457-29c3-7570-96db-a7ba3273686b` kimliğini doğruladı.
3. Çalışan group worker üzerinden republish edildi. Kullanıcı panelden
   check/fetch/reload yerine tam cihaz yeniden başlatması ve Morph açılışıyla
   yönlendirildi (simülatörde Device → Restart).
4. İlk cold restart sonrasında kullanıcı hâlâ hata ekranı gördüğünü bildirdi.
   Bu açılıştaki update kimliği ayrıca okunmadı.
5. Morph’u 30 saniye açık bırakıp ikinci tam yeniden başlatma talimatı verildi.
   Kullanıcı ikinci açılışta S0’ın geldiğini bildirdi. Ardından panelde
   `01a19459-f9dd-76e2-bfb0-19de2e0e1dfc`, Embedded=false ve
   Acil başlangıç=false değerlerini doğruladı.

## Testte bulunan ve düzeltilen sorunlar

- İlk build `d5199129-01aa-4367-a8c8-e52fcac2dc52`, EAS’in Git bulunmayan
  workspace için JSON’dan önce stdout’a yazdığı root uyarısı nedeniyle yayın
  başlamadan failed/none oldu. `EAS_PROJECT_ROOT` sabitlendi; gerçek izole
  workspace sorgusu ve kurulu EAS NoVcs regresyon testi geçti. Başarısız deneme
  geçmişte korundu; yeni build ile S0 yayınlandı.
- EAS republish başarılı oldu; 27.2.0’ın nested branch/runtime JSON biçimini
  parser reddedince build `reconcile_required` kaldı ve kuyruk durdu. Mevcut EAS
  group’unun build mesajı, hedefi ve çalışan HBC hash’i doğrulandı; aynı group
  `reconcile` ile aynı build’e kaydedildi. İkinci yayın oluşturulmadı. Parser
  düzeltmesi ve sıkı kimlik/branch/runtime/platform regresyon testi geçti.

## Son durum ve kontroller

- Production ve cihazdaki son çalışan group/update yukarıdaki republish kaydıdır.
- DB’de bir snapshot, dört build/job geçmiş kaydı vardır: yayın öncesi bir
  başarısız deneme ve üç başarılı yayın. Queued/running build job ve
  publishing/reconcile_required build sayıları sıfırdır.
- Node 24.22.2 ile son 24 lint/typecheck görevi geçti. Altı shell testi, sekiz
  worker testi, ağ kapalı Docker’da sekiz worker testi ve hosted Storage/DB
  smoke testindeki 17 kontrol geçti.
- Docker image: `sha256:5d425fe7b89d26ef48ae2973969deb45323361405b3c553bb90e36578756fdb2`.
- Agent, backend orkestrasyonu ve Fly.io deployment sonraki kapsamdadır.
  Build runner’ın güvenilmeyen agent kaynakları için credential/filesystem
  izolasyonu, dependency değişikliği desteği ve stale-job operasyonu sınırları
  [worker notunda](BUILD-WORKER.md) kayıtlıdır.

Makine kanıtı: [build-worker-evidence.json](build-worker-evidence.json).
Çalıştırma komutları: [BUILD-WORKER.md](BUILD-WORKER.md).
