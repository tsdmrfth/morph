# Security policy

Morph runs model-written code and publishes it to devices, so security reports are taken seriously.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's private vulnerability reporting (the repository's *Security* tab → *Report a vulnerability*) and include a description, reproduction steps and the affected component.

## Scope

In scope: escapes from the Docker runner or the agent's scoped tools, credential exposure, cross-user data access (RLS or Storage), tampering with immutable snapshots or build inputs, and bypassing request or publish gating.

Documented limits are not vulnerabilities: the shell and user app share one JavaScript runtime and this is not a JS sandbox, and the MVP is single-user (see "Current scope" in the README).

## Running your own instance

Keep `EXPO_TOKEN`, `SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY` and `ANTHROPIC_API_KEY` server-side only. Never place them in `EXPO_PUBLIC_*` variables or the mobile bundle.
