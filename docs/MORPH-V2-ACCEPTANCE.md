# Morph v2 kabul durumu — 1 Kasım 2026

Başlangıç commit'i: `1110a4b59566544c10d3166e9caa54b242b94f8c`.
Başlangıçta çalışma ağacı temizdi. Önceki Sprout/v1 testleri bu runtime için
kabul kanıtı değildir.

| Kabul | Durum / kanıt |
|---|---|
| Update destekli native binary ve S0 | iPhone SE (3rd generation), iOS 26.5 simülatöründe S0 görüldü. |
| Morph v2 OTA | Kullanıcı cihazda uygulandığını doğruladı; bu oturumda simülatör panelinde de çalışan update kimliği görüldü. |
| Native session restore ve signout | Kullanıcı giriş sonrası tam kapatma/açmada oturumun korunduğunu ve çıkış sonrası tekrar giriş istendiğini doğruladı. Agent bu akışı yeniden çalıştırmadı. |
| V2 render fallback + overlay | Geçti: kontrollü hata OTA’sında fallback, retry ve Morph paneli erişilebilir kaldı; hatalı update kimliği panelden doğrulandı. |
| V2 republish + cold restart geri dönüşü | Geçti: çalışan group yeniden derlenmeden republish edildi; ikinci cold launch S0 ve yeni republish kimliğini açtı. |
| Immutable kaynak girdileri | `1110a4b` için yerel S0/shell dosya envanteri hazırlandı; Storage snapshot ve DB build eşlemesi henüz yok. |

EAS CLI 27.2.0 ile `channel:view production` ve doğrulanmış group için
`update:view --json` yeniden sorgulandı. Hedef proje
`700796af-417d-4d13-8ee2-f34cfe4f825c`, channel → branch
`production` → `production`, runtime `morph-sdk58-v2`.

Test öncesi çalışan group: `096a7aee-47f2-4649-bfd9-30f6c25e5eda`.
Test öncesinde simülatör panelinde görülen iOS update:
`01a193f9-c9ef-7f90-874b-b6362c4a9c09`. Bu kaynaklar eski dirty yayına
aittir; [yayın kaydı](ota-2026-11-01.json) korunur. `1110a4b` envanteri
geriye dönük olarak o yayının snapshot'ı kabul edilmez.

## Tamamlanan rollback senaryosu

İlk kontrollü production yayını otomatik onay incelemesince reddedildi. Kullanıcı,
tüm uyumlu iOS cihazlarını etkileyebilecek kontrollü render hatası yayını ve
ardından çalışan group’a dönüş için açık onay verdi; sonraki istek onaylandı.

Node 24.22.2 / EAS CLI 27.2.0 altında `apps/shell` dizininde:

```bash
EXPO_PUBLIC_MORPH_TEST_CRASH=1 pnpm eas update --channel production --environment production --platform ios --message 'Morph v2 controlled render failure acceptance 2026-11-01' --non-interactive --json
pnpm eas update:republish --group 096a7aee-47f2-4649-bfd9-30f6c25e5eda --destination-channel production --platform ios --message 'Morph v2 acceptance rollback to verified OTA' --non-interactive --json
```

| İşlem | EAS group | iOS update |
|---|---|---|
| Kontrollü hata | `95446db7-b246-4aec-bcf5-9a94e036875a` | `01a19424-738b-7042-aa61-5b3f9b6e99fa` |
| Çalışan kaynağı republish | `a7c9e227-c1d9-4fc5-b5fd-45f4d9a46407` | `01a19426-aebc-7008-a58a-e1498bc8ce05` |

1. Native panelden kontrollü hata indirildi ve uygulandı. “Uygulama açılamadı”
   fallback’i, “Tekrar dene” ve Morph düğmesi görüldü. Panel açıldı; hatalı
   update kimliği, production/v2, embedded=false ve emergency=false doğrulandı.
2. Önceden cihazda doğrulanmış group republish edildi. Export/install/rebuild
   yapılmadı. Channel sorgusu yeni group’un production branch’inde olduğunu
   doğruladı.
3. Republish sonrası ilk cihaz yeniden başlatması ve Morph cold launch’ı hâlâ
   hatalı sürümü açtı. Arka plan indirmesi için uygulama açık bırakıldı.
4. İkinci gerçek cihaz yeniden başlatması ve Morph cold launch’ı S0 ekranını
   açtı. Panelde `01a19426-aebc-7008-a58a-e1498bc8ce05`, production/v2,
   embedded=false ve emergency=false görüldü. Republish sonrası uygulama içi
   kontrol/indirme/reload kullanılmadı. Cold restart için Simulator menüsündeki
   Device → Restart ve App Library’den Morph açılışı kullanıldı.

İlk OTA indirmesinden önce CUA panel kaydırma etkileşimi sonuç vermedi;
simülatör yeniden başlatıldıktan sonra erişilebilirlik öğeleriyle panel kontrolü
çalıştı. Kabul sonucu sadece yukarıda görülen native UI davranışına dayanır.
Render dışındaki başlangıç/sonsuz döngü hataları denenmedi.

Kaynak hash’leri, komut girdisi, yayın/republish kimlikleri ve gözlemler:
[morph-v2-rollback-evidence.json](morph-v2-rollback-evidence.json).
Hatalı yayın HEAD `1110a4b` üzerinde doküman/script değişiklikleri bulunan dirty
ağaçtan yapıldı; gerçek dosya hash’leri kaydedildi. Geri dönülen yayın ise
[önceki dirty OTA’nın](ota-2026-11-01.json) aynı kaynaklarını kullanır.
Republish’in yeni kimliği `1110a4b` snapshot’ına bağlanmaz.

**Faz 2 manuel native kabulü tamamlandı.** Faz 3’te worker yayınlarıyla aynı
hata/rollback senaryosu tekrar geçmeden agent entegrasyonuna başlanmayacak.
Sıradaki iş, [S0 kaynak envanterinden](s0-source-1110a4b.json) kalıcı snapshot ve
build girdilerini oluşturup build worker’ı uygulamaktır. Storage upload ve DB
build eşlemesi henüz yapılmadı.

## Bu oturumdaki kontroller

- Node 24.22.2 altında 24 lint/typecheck görevi ve altı shell testi geçti.
- Envanter kısa ve tam commit hash'iyle aynı çıktı verdi; kayıtlı JSON ile
  birebir karşılaştırıldı. Tüm S0/shell girdilerinin SHA-256 değerleri Git
  blob'larıyla ayrıca kontrol edildi; geçersiz ref reddedildi.
- `git diff --check` geçti. Mobil uygulama kaynakları değişmedi; yeni native
  build yapılmadı. Kontrollü hata OTA yayını iOS export’u başarıyla çalıştırdı;
  republish export çalıştırmadı. Kabul doğrulaması sırasında commit/push yapılmadı.
