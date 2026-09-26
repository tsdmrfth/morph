# Setup — hesap/login gerektiren manuel adımlar

Faz 1'in geri kalanı (monorepo iskeleti, migration dosyaları, paylaşılan paketler) kod olarak repoda hazır. Aşağıdaki adımlar kimlik/hesap gerektirdiği için elle çalıştırılmalı.

## 1. Node & bağımlılıklar

```bash
nvm install && nvm use   # .nvmrc → Node 20
pnpm install
```

## 2. Supabase

Supabase CLI zaten kurulu (`brew install supabase/tap/supabase`).

1. Hesabına giriş yap:
   ```bash
   supabase login
   ```
2. [supabase.com/dashboard](https://supabase.com/dashboard)'da yeni bir proje oluştur, ardından repoyu ona bağla:
   ```bash
   supabase link --project-ref <project-ref>
   ```
3. `supabase/migrations/`'daki şemayı uzak projeye uygula:
   ```bash
   supabase db push
   ```
4. Proje ayarlarından (Settings → API) `SUPABASE_URL`, `anon` ve `service_role` key'lerini al, `.env`'e yaz (`.env.example`'ı kopyala).
5. Tipleri üret:
   ```bash
   supabase gen types typescript --linked > packages/db/src/generated-types.ts
   ```

### Lokal geliştirme (opsiyonel, Docker gerektirir)

Bu makinede Docker kurulu değil. Kurulduktan sonra:

```bash
supabase start   # lokal Postgres + Studio, migration'ları otomatik uygular
```

## 3. Expo / EAS

EAS CLI zaten kurulu.

1. Giriş yap:
   ```bash
   eas login
   ```
2. `apps/shell` Expo projesi Faz 2'de oluşturulduktan sonra, o dizinde:
   ```bash
   eas init
   ```
3. MVP için tek bir update channel tanımla (§6, tek-channel kısıtı):
   ```bash
   eas channel:create production
   ```
4. `build-worker`'ın non-interactive kullanacağı robot access token'ı oluştur: [expo.dev](https://expo.dev) → hesap ayarları → Access Tokens → "Create Token". Değeri `.env`'de `EXPO_TOKEN` olarak sakla — bu token repoya commit edilmemeli.

## 4. Doğrulama

```bash
pnpm install
pnpm turbo run typecheck lint
```
