# Changelog

Releases of the step 18 server. Each release bumps `package.json`'s version and `src/release.ts` (they must match: a test checks), and `/healthz` reports it.

## 1.0.0 (2026-12-11)

- First release with separate dev, staging and production environments.
- `/healthz`, reporting the environment and the release.
- CI/CD: tests on every push, staging on main, production after the eval gate and an approval.
- Everything from steps 11 to 17: drafts and write limits, imports, reports as Workflows and tasks, events, approvals, audit log, structured logs and traces.
