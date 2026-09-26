-- Kullanıcı izolasyonu (§1: "RLS ile kullanıcı izolasyonu bedava geliyor").
--
-- Tüm yazımlar (snapshot/build/job oluşturma, durum güncelleme) backend-api ve
-- worker'lar tarafından service-role key ile yapılır, ki bu RLS'i tamamen bypass
-- eder. Bu yüzden authenticated rolüne sadece kendi satırlarını okuma izni
-- veriyoruz; client'tan doğrudan insert/update/delete için policy yok.

alter table user_apps enable row level security;
alter table app_snapshots enable row level security;
alter table builds enable row level security;
alter table jobs enable row level security;

create policy "user_apps_select_own" on user_apps
  for select to authenticated
  using (auth.uid() = user_id);

create policy "app_snapshots_select_own" on app_snapshots
  for select to authenticated
  using (auth.uid() = user_id);

create policy "builds_select_own" on builds
  for select to authenticated
  using (auth.uid() = user_id);

create policy "jobs_select_own" on jobs
  for select to authenticated
  using (auth.uid() = user_id);
