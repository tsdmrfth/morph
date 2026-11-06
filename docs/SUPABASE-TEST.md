# Morph — Supabase bağlantısı ve auth doğrulaması

## 1 Kasım 2026 kabul güncellemesi

Kullanıcı Morph v2'de giriş sonrası uygulamayı tamamen kapatıp açınca oturumun
korunduğunu ve çıkış yaptıktan sonraki açılışta tekrar giriş istendiğini doğruladı.
Native session restore/signout kabulü kullanıcı doğrulamasıyla kapatıldı; agent
bu akışı yeniden çalıştırmadı. CUA erişimi bu oturumda çalıştı; simülatör panelinde
v2 runtime ve doğrulanmış OTA update kimliği görüldü. Native render hatası ve
republish/cold restart kabulü de açık kullanıcı onayı sonrası tamamlandı.
Ayrıntılar: [Morph v2 kabul kaydı](MORPH-V2-ACCEPTANCE.md).

Aşağıdaki 31 Ekim native bekleme kaydı tarihseldir.

31 Ekim 2026. Hosted proje: `jvvejdvrgmtttfqwvulj`.

## Uygulanan değişiklikler

- Üç migration uygulandı: başlangıç şeması, kullanıcıya ait satırları okuma RLS'i,
  explicit API grants ve private `snapshot_blobs` bucket'ı.
- `packages/db/src/generated-types.ts` gerçek public şemadan üretildi.
- Dört tabloda RLS açık. Authenticated rol yalnızca kendi satırlarını okur;
  anon rolün tablo erişimi, mobil insert/update/delete yetkisi yok.
- Snapshot kaynaklarının Storage erişimi yalnızca server/worker'a açıktır.
  Mobil kullanıcılar kendi kaynak dosyalarını bile doğrudan indirmez/yüklemez.
- Mobil auth, sunucu DB wrapper'ından ayrıdır. Public config dışında anahtar
  bundle'a alınmaz. Yapılandırma scripti service-role/secret değerlerini reddeder.
- AsyncStorage kalıcı oturumu, AppState refresh yönetimi, Auth sunucusunda
  kullanıcı doğrulaması, giriş/çıkış ve başarısız doğrulama için retry UI eklendi.
- Aynı kimliğin token yenilemesi UserApp'i remount etmez. Giriş yapılandırılmışsa
  doğrulanmış oturum olmadan UserApp açılmaz. Backend istek düğmesi kapalı kalır.
- AsyncStorage native modülü nedeniyle runtime `morph-sdk58-v2` oldu. Eski
  Morph/Sprout binary'si bu auth bundle'ını OTA ile alamaz; yeni binary gerekir.
- Morph EAS projesinin production ortamına yalnızca public URL/key eklendi.

## Gerçek servis doğrulaması

`node scripts/verify-supabase.mjs` iki disposable confirmed hesap oluşturdu,
e-posta göndermeden 20 kontrolü geçti ve hesapları/fixture satırlarını/Storage
nesnesini temizledi. Kontroller:

- İki hesapla parola girişi ve sunucudan kullanıcı kimliği doğrulaması.
- Her hesap için `user_apps`, `app_snapshots`, `builds`, `jobs` tablolarında
  sadece kendi satırının okunabilmesi.
- Mobil job yazımının ve anon DB okumasının engellenmesi.
- Bucket'ın private olması; authenticated ve anon kaynak indirmelerinin,
  authenticated kaynak yüklemesinin engellenmesi.
- Gerçek session refresh ve signout sonrası refresh token'ının iptali.

Admin anahtarı sadece Supabase CLI'ın mevcut oturumuyla süreç belleğinde
kullanıldı; dosyaya, loga, mobil env'e veya EAS'e yazılmadı.
Özet kanıt: [supabase-evidence.json](supabase-evidence.json).

## Shell testleri ve derleme

Altı React testi başarılı: mevcut S0/error boundary testleri, doğrulanmış
giriş/çıkışta UserApp mount kontrolü, geçersiz saklanan session'ın engellenmesi,
geçerli session restore ve aynı kimlikte token refresh sırasında state korunması.
Son monorepo kontrolünde 24 lint/typecheck görevi geçti. SDK bağımlılık ve peer
kontrolleri başarılı; iOS/Android Hermes export başarılı. `db push --dry-run`
remote şemanın güncel olduğunu gösterdi; ayrı SQL kontrolünde kalan servis smoke
hesabı sayısı sıfırdı.

Native cihaz testi sonuçları aşağıdaki kayıt tamamlandığında ayrıca belirtilir;
bu otomatik testler gerçek native persistence testi yerine geçmez.

## Kapsam sınırları

- Tek kalıcı test hesabı kullanıcı tarafından Authentication → Users üzerinden
  oluşturulup uygulamada kullanılacak. Gerçek kullanıcının şifresi alınmadı.
- Kayıt, parola sıfırlama, magic link ve OAuth eklenmedi; Auth provider ve SMTP
  ayarları değiştirilmedi.
- UserApp ve shell aynı JS runtime'ındadır. Auth gate/storage ayrı bir sandbox
  veya kötü niyetli UserApp'e karşı token izolasyonu sağlamaz.
- Backend/worker, immutable snapshot oluşturma ve kalıcı EAS build eşlemesi
  sonraki fazlardadır; kullanıcı için ilk `user_apps` satırını backend oluşturacak.

## Native sonuç ve bekleyen kabul testi

Morph v2 iOS release binary temiz üretilmiş native projeden sıfır hata ile
derlendi (CLI özeti iki uyarı), iOS 26.5 / iPhone SE simülatörüne kuruldu ve
normal launch komutu çalıştırıldı. Native Updates DB tanı kaydında
`morph-sdk58-v2` için iki başarılı, sıfır başarısız başlangıç görüldü; bu kayıt
tek başına native auth akışının kanıtı sayılmadı. Yeni Expo.plist içinde Morph EAS update URL'si,
production channel ve `morph-sdk58-v2` runtime'ı kontrol edildi. Son iOS/Android
export iki Metro worker ile başarılı oldu.

Native login → cold restart → session restore → signout akışı **henüz gerçek
UI üzerinden doğrulanmadı**: CUA app seçimi, inventory ve kernel reset sonrasında
`Sky Computer Use native pipe startup failed` hatası verdi. UI erişimini başka
bir otomasyon yöntemiyle aşmaya çalışılmadı. Native test için açılmış üçüncü
geçici hesap da kullanılmadan silindi; e-posta gönderilmedi. Son SQL
kontrolünde tüm geçici test hesaplarının sayısı sıfırdı.

Kullanıcı kendi confirmed test hesabıyla uygulamada giriş yapmalı; uygulamayı
tam kapatıp açınca tekrar parola istemeden oturumun sunucuda doğrulandığını,
Morph panelinden çıkış yaptıktan sonra yeniden açılışta giriş istendiğini
kontrol etmeli. Bu cihaz kabul adımı tamamlanmadan native session persistence
başarılı sayılmayacak. Gerçek Auth servisi ve React state testleri yukarıda ayrı
kanıtlanmıştır. Morph v2 OTA/rollback kabulü bu Supabase kurulumunun kapsamı
olarak yeniden çalıştırılmadı.
