# Contributing

1. Fork the repository and create a branch from `main`.
2. Run checks before opening a pull request:
   - `npm run typecheck`
   - `npm test`
   - `npm run build`
3. Open a pull request against `main` describing the change and test results.

## Safety Rules

- Never commit `.env`, `data/`, `*.db`, `*.pem`, `*.key`, or real API keys.
- Use synthetic demo data in tests and docs.
- Report security issues through [`SECURITY.md`](SECURITY.md), not public issues.
