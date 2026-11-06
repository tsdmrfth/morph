# Shell kaynakları ve S0

- `shell/`: korunan React Native shell. Auth/session alanı, update istemcisi,
  UserApp render error boundary ve floating overlay burada yaşar.
- `user-app/`: S0 seed. Snapshot'a dönüşecek kaynak ağacının başlangıcıdır;
  shell kaynaklarını içermez. `src/App.tsx` varsayılan export'u mount edilir.
- `apps/shell`: bu iki workspace'i birleştiren Expo host'u ve native/EAS config.

Metro, `expo/metro-config` ile monorepo'yu otomatik çözümler. Elle watchFolders
veya nodeModulesPaths ayarı yok. pnpm'in izole kurulumunda Metro'nun Expo
autolinking çözümlemesi kullanılır; Jest host bağımlılıklarını açıkça eşler.

Bu düzen bir JS sandbox değildir. Boundary render hatalarını yakalar;
başlangıç/import hataları ve sonsuz döngüler shell'i de etkileyebilir.

Build worker sabit bir Git commit'inden `core/shell` ve Expo host/config'i almalı,
`core/user-app` yerine seçilen tam snapshot'ı koymalı, kök lockfile ve native
runtime sözleşmesini korumalıdır. Seed'in workspace devDependencies girdileri
monorepo doğrulamasına aittir. Snapshot materialization ve bağımsız agent
workspace'i sonraki fazdadır; bu dizin henüz Storage'da immutable snapshot değildir.

Çalıştırma ve OTA kabul testi: [SETUP.md](../SETUP.md),
[test kaydı](../docs/SHELL-TEST.md).
