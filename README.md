# Morph

![CI](https://github.com/tsdmrfth/morph/actions/workflows/ci.yml/badge.svg)
![License](https://img.shields.io/badge/license-MIT-blue)
![Status](https://img.shields.io/badge/status-experimental%20MVP-orange)
![Expo SDK](https://img.shields.io/badge/Expo%20SDK-58-000020?logo=expo)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)

A mobile app that changes itself from a prompt.

Morph is an experimental self-modifying mobile app. Type what you want changed inside the running app, follow an AI agent as it edits the app's own source, and receive the new version on the same device through an Expo over-the-air update.

The React Native shell provides authentication, a request composer, live progress, version history, and update controls. It stays fixed and trusted; the agent only edits a separate user-app snapshot, and the build pipeline validates that snapshot before publishing it with EAS.

## How it works

1. Sign in through Supabase and submit a change from the mobile shell.
2. The backend records the request and queues an agent job.
3. A Claude agent edits a scoped copy of the user app.
4. Validation and an isolated Docker runner check the resulting snapshot.
5. The worker publishes a compatible EAS update, which the device can download and apply.

```mermaid
%%{init: {"themeVariables": {"fontSize": "22px"}, "flowchart": {"nodeSpacing": 40, "rankSpacing": 40, "padding": 16}}}%%
flowchart LR
    U["Mobile<br/>shell"] --> API["Backend<br/>API"]
    API --> Q[("Job<br/>queue")]
    Q --> A["Agent<br/>worker"]
    A --> B["Build<br/>worker"]
    B --> E["EAS<br/>Update"]
    E -->|OTA| U
    A -. live events .-> U
```

Snapshots pin the shell commit, source manifest, dependency lockfile, and native runtime. Request, agent, and build logs are stored locally under `.morph/logs/`.

## Repository

| Path                  | Purpose                                                        |
| --------------------- | -------------------------------------------------------------- |
| `apps/shell`          | Expo host, native configuration, and shell tests               |
| `core/shell`          | Authentication, request UI, version history, and OTA controls  |
| `core/user-app`       | Initial app source used to create the first snapshot           |
| `apps/backend-api`    | Authenticated request intake and progress endpoints            |
| `apps/agent-worker`   | Scoped agent execution and snapshot generation                 |
| `apps/build-worker`   | Snapshot storage, isolated validation, and EAS publication     |
| `packages`            | Shared types, database client, validation, and tooling         |
| `supabase/migrations` | Database schema, queue functions, and access policies          |
| `scripts`             | Environment setup, worker entry points, and verification tools |

## Getting started

Use Node **24.22.2** (see `.nvmrc`) and pnpm **11.6.0**. Native development requires Xcode or the Android SDK. The build runner requires Docker; authentication and publication require your own Supabase and Expo accounts.

```bash
nvm install
nvm use
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
```

### Expo identity

Morph ships no Expo project ID or owner; every installation uses its own EAS project. Create one, then set both values in `.env` (they are public identifiers, not secrets):

```bash
cd apps/shell && pnpm eas login && pnpm eas init   # prints the project ID
# .env
EXPO_OWNER=<your-expo-account-or-org>
EXPO_PROJECT_ID=<project-id-from-eas-init>
```

`pnpm shell:env` copies them into the ignored `apps/shell/.env.local`, the build worker and Docker runner read them from `.env`, and the EAS `production` environment needs the same two values. `app.config.ts` and the build worker fail fast when they are missing.

### Supabase

Create a Supabase project and fill in `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in `.env`. The legacy `SUPABASE_ANON_KEY` is also supported. Configure a server secret or service-role key for the backend and workers.

With the Supabase CLI installed and authenticated:

```bash
supabase link --project-ref <your-project-ref>
supabase db push --dry-run
supabase db push
pnpm shell:env
```

The migrations create the schema, row-level access policies, and private `snapshot_blobs` bucket. Create an email/password user through Supabase Auth; the shell currently provides sign-in, without a registration flow.

`pnpm shell:env` checks the linked project and copies only the public URL/key into the ignored `apps/shell/.env.local` file. Server credentials belong only in `.env` or your server environment.

### Mobile shell

```bash
pnpm shell:start
# Local native builds:
pnpm --filter @morph/shell ios
pnpm --filter @morph/shell android
```

Update the slug, native identifiers (`com.morph.shell`), and URL scheme in `apps/shell/app.config.ts` for your own app before publishing. The Expo identity comes from the environment (see [Expo identity](#expo-identity)); the repository contains no project ID or owner of its own.

Configure the same public Supabase values in the EAS `production` environment as `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. The checked-in build profiles target the `production` channel.

```bash
cd apps/shell
pnpm eas login
pnpm eas build --profile simulator --platform ios
# Physical device build:
pnpm eas build --profile production --platform ios
```

OTA updates require a compatible native build. Increment `runtimeVersion` and rebuild whenever native dependencies change. Expo Go alone does not verify the OTA flow.

### Backend and workers

Set `ANTHROPIC_API_KEY`, `AGENT_AUTH_MODE=api_key`, and an EAS `EXPO_TOKEN` in your server environment. Build the isolated runner image:

```bash
docker build -t morph-build-runner:phase4 apps/build-worker/runner
```

Pin `MORPH_HEAD_SHELL_COMMIT` to the full trusted shell commit. Create the initial snapshot for your Supabase user's UUID:

```bash
pnpm build-worker s0 <shell-commit> <user-id>
```

Run the API and queue consumer in separate terminals:

```bash
pnpm agent-backend serve
pnpm agent-backend poll
```

The API binds to `127.0.0.1:3000` by default. Expose it through an HTTPS endpoint you control and enter that URL in the mobile request panel. Publication requires `MORPH_ALLOW_PUBLISH=1`; keep it disabled while configuring the stack.

For a personal local Claude CLI session, use `AGENT_AUTH_MODE=subscription` with `pnpm agent-backend poll --local-subscription`. Hosted workers use API-key authentication.

Additional operator commands are available through `pnpm build-worker`: `enqueue`, `republish`, `check`, `once`, `poll`, and `reconcile`. Their argument checks are defined in `apps/build-worker/src/index.ts`.

## Development checks

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm -r --if-present test
pnpm shell:export
```

Optional integration checks require external services and create temporary test data. Use a dedicated test project:

```bash
node scripts/verify-supabase.mjs
node scripts/verify-build-worker.mjs <shell-commit>
node scripts/verify-runner-export.mjs <shell-commit>
pnpm --filter @morph/agent-worker test:queue
pnpm --filter @morph/build-worker test:runner
pnpm --filter @morph/build-worker test:validation
```

## Current scope

Morph targets a single-user MVP with one production update channel. Per-user distribution and multi-tenant orchestration need additional work before serving independent users.

The shell and user app share a JavaScript runtime. The render error boundary handles component render failures; it cannot recover every import error or infinite loop. Agent workspace restrictions and the isolated build runner are separate from runtime isolation on the device.

The operator CLI workspace is a placeholder. Current operator commands run through the build-worker entry point.

## Documentation

| Doc | Topic |
| --- | --- |
| [docs/AGENT-ORCHESTRATION-PLAN.md](docs/AGENT-ORCHESTRATION-PLAN.md) | Agent orchestration decisions, status and progress log |
| [apps/agent-worker/eval/README.md](apps/agent-worker/eval/README.md) | Local evaluation harness for the agent flow (baseline, arms, thresholds) |
| [docs/AGENT-TOOLING-PLAN.md](docs/AGENT-TOOLING-PLAN.md) | Planned documentation, planning and skill tooling for the agent |

## Contributing

Issues and ideas are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
