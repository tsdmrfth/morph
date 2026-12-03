# Contributing

Thanks for your interest in Morph. This is an early, experimental project, so please open an issue to discuss larger changes before sending a pull request.

## Setup

```bash
nvm install && nvm use            # Node 24.22.2 (see .nvmrc)
corepack enable
pnpm install --frozen-lockfile
pnpm format:check && pnpm lint && pnpm typecheck && pnpm -r --if-present test
```

Docker is only needed for the runner and queue integration tests (`test:runner`, `test:queue`). Running the whole pipeline needs your own Supabase, Expo and Anthropic accounts; see the README.

## Ground rules

- **TypeScript only**, strict mode. No `any` escape hatches without a comment explaining why.
- Keep the trust boundaries intact. Code that runs model output must stay inside the Docker runner, and the agent must never gain access to `core/shell`, native config, credentials or the network. Changes touching `apps/build-worker`, `apps/agent-worker` or `packages/validation` need tests.
- Never commit secrets, tokens, tunnel URLs or user data. `.env` is gitignored; add new variables to `.env.example`.
- Database changes are new, timestamped files in `supabase/migrations`. Regenerate `packages/db` types afterwards.
- Format with `pnpm format`. Use conventional-style commit messages (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).

## Pull requests

1. Branch from `main`.
2. Make sure format, lint, typecheck and tests pass.
3. Describe what changed, why, and how you verified it.
