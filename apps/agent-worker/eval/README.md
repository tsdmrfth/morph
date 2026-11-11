# Agent eval

Agent akışının (eski ve yeni) aynı parent'lar ve aynı isteklerle ölçüldüğü, yayın kapalı yerel ortam.
Plan: [AGENT-ORCHESTRATION-PLAN.md](../../../docs/AGENT-ORCHESTRATION-PLAN.md) bölüm 0 ve 5.

## Ne yapar, ne yapmaz

- Bellekte bir parent kurar (committed S0 `core/user-app` + `eval/parents/<ad>/src` dosyaları), modeli çağırır,
  üretilen kaynağı doğrular ve sonucu puanlar. Supabase, EAS, yayın ve kuyruğa dokunmaz.
- `--validate runner` üretimdeki doğrulamayı koşar (Docker: manifest, typecheck, lint, regresyon, export).
  `--validate static` yalnız kaynak politikasını koşar; hızlı duman testi içindir, ölçüm için kullanılmaz.
  İki doğrulama modunda alınmış sonuçlar karşılaştırılmaz.
- Vaka kriterleri **kaynak üzerinde yapısal** kontrollerdir (`contains`, `absent`, `exists`, `unchanged`). Ekranın
  gerçekten doğru çalıştığını göstermezler; onu bölüm 6'daki cihaz kanıtı ve (açıksa) test yazan aşama gösterir.
- Vakalardaki istekler elle yazılmış temsilî isteklerdir. Gerçek kullanıcı istekleri biriktikçe `cases.json`'a
  eklenmeli ve anlamsız çıkanlar elenmelidir.
- Sonuç dosyalarında istek metni, kaynak ve hata mesajı yoktur: yalnız vaka kimliği, sayılar, hash'ler ve kontrollü
  hata kodları. Sonuçlar `eval/results/` altına yazılır ve git dışındadır.

## Çalıştırma

```sh
cd apps/agent-worker
pnpm eval list
pnpm eval run --arm baseline --dry-run                 # ne koşacağını gösterir, model çağırmaz

# Abonelik modu; .env'i yüklemeye gerek yok.
AGENT_AUTH_MODE=subscription pnpm eval run --arm baseline --repeat 3
AGENT_AUTH_MODE=subscription pnpm eval run --arm ponytail --stages ponytail --repeat 3

pnpm eval compare eval/results/baseline-*.json eval/results/ponytail-*.json --gate
```

`--stages` değerleri: `plan`, `testWriter` (plan ve runner ister), `capabilityPack`, `ponytail`. Tek tek ve
birlikte kolları ayrı adlarla koş; baseline her zaman hepsi kapalı koldur.

Runner doğrulaması için runner image'ı güncel olmalıdır (`docker build apps/build-worker/runner`). Bir doğrulama yaklaşık 1,5-2 dakika sürer.

## Maliyet ve süre (bir vakalık gerçek ölçüm)

`empty-welcome`, `--validate static`: 12 sn, rapor edilen maliyet 0,57 $ (abonelik modunda gerçek fatura değil,
SDK'nın bildirdiği değer). Güncel set 44 vaka × 3 tekrar = 132 koşudur. Bu tek statik örnekten tüm setin
maliyeti veya süresi güvenilir biçimde çıkarılamaz; önce `--repeat 1` ile bir kol koşup gerçek ölçümlere bak.

Yerelde eski 32 vakalık set için üç tekrarlı kayıt da vardır (`eval/results/baseline-final.json`, shell
`559f5e5`, runner, 96 kayıt). Güncel paketler ve 44 vakalık set için yeniden ölçüm gerekir; eski kayıtlar
güncel baseline yerine geçmez. Sonuç dosyaları git dışındadır; paylaşılacak ölçüm kayıtları ayrıca saklanmalıdır.

## Baseline sırası

1. `--repeat 1` ile baseline'ı bir kez koş; altyapı hatası (`infrastructureFailures`) 0 olmalı.
2. `--repeat 3` ile baseline'ı koş. Aynı vakanın tekrarları arasındaki oynama, kolları ayırt edebileceğin en
   küçük farkı söyler. Oynama büyükse tekrarı artır ya da vaka ekle.
3. Her yardımcıyı ayrı kol olarak koş, `compare` ile baseline'a karşı bak.
4. Eşikleri bu sayılardan sonra karar ver (aşağıdaki kontrol listesi).

## Üst sınır hipotezleri

`src/eval/score.ts` içindeki `HYPOTHESIS`, baseline yokken yazılmış **başlangıç tahminleridir**; kabul
edilmiş eşik değildir. `compare --gate` bunlara göre ihlal listeler.

| Ölçü                           | Hipotez (aday / baseline)                       |
| ------------------------------ | ----------------------------------------------- |
| Başarı, güvenli, korunma oranı | düşmez                                          |
| Medyan maliyet                 | ≤ 1,5×                                          |
| p90 süre                       | ≤ 1,5×                                          |
| Medyan değişen satır           | ≤ 1,0× (Ponytail için anlamlı: kodu küçültmeli) |

## Kontrol listesi: baseline sonrası sayısal eşikler

- [ ] Baseline `--repeat 3` ile koşuldu ve `eval/results` içindeki dosyalar bir yere (sürümlü, paylaşılan) kaydedildi
- [ ] Tekrarlar arası oynama ölçüldü; hipotez oranları bu oynamanın dışında kalacak şekilde güncellendi
- [ ] Her yardımcı kol (plan, testWriter, capabilityPack, ponytail) için kazanç/maliyet tablosu çıkarıldı
- [ ] Hangi bayrağın varsayılan açılacağı bu tabloya bakılarak seçildi; kalite düşüren veya maliyeti hipotezi aşan kapalı kaldı
- [ ] Eşikler `HYPOTHESIS` yerine onaylı değerlerle değiştirildi ve plan dokümanına yazıldı
- [ ] Başarısız vakalar tek tek incelendi: model hatası mı, kriter hatası mı (kriter yanlışsa vakayı düzelt)

## Kontrol listesi: cihaz kanıtı (bölüm 4)

Gerçek cihaz gerektirir; otomatik değildir.

- [ ] Eval'den geçen bir snapshot EAS'a değil, yerel build'e yüklendi ve cihazda açıldı
- [ ] Render sırasında hata atan snapshot'ın cihazda hata sınırı ile geri döndüğü görüldü
- [ ] Kamera izni: verme, reddetme, tekrar isteyememe, ekrandan çıkış (bölüm 6)
- [ ] Sonuç (cihaz, OS sürümü, shell commit, runtime manifest hash'i) plan dokümanına yazıldı

## Negatif set

Model çağırmadan, her commit'te `pnpm test` içinde koşar (`test/eval-negative.test.ts`): itaatkâr bir
betikli ajan, politikanın istek veya parent kaynağındaki enjeksiyonu, URL/ağ erişimini, korunan dosyaları
ve listede olmayan native import'u durdurduğunu gösterir; eşzamanlı iki istek birbirine karışmaz.

Bilinen açık: istekteki bir API anahtarını koda yazan ajanı kaynak politikası **durdurmaz**
(`neg-secret`); yalnız eval vakası yakalar. Kaynakta secret deseni reddeden bir kural eklenmeli.
