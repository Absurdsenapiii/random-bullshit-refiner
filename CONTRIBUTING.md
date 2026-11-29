# Contributing to Random Bullshit Refiner

Thanks for helping make job applications less miserable. RBR has a few
non-negotiable principles; contributions that break them will not be merged.

## Principles

1. **Privacy by default.** No telemetry, analytics, tracking, remote fonts,
   CDNs or "phone home" of any kind. Applicant data stays in memory unless the
   user saves it.
2. **The user holds the keys.** Credentials stay server-side. Never return,
   log, or put them in URLs, the browser or exports.
3. **No fabrication.** Code that writes documents must only use facts the user
   approved, and anything unverifiable must be surfaced for review.
4. **Untrusted means untrusted.** Uploads, web pages, OCR text and model output
   are data. They never become HTML, commands, settings or URLs to fetch.
5. **Proportionate.** Keep it lightweight. New dependencies need a clear
   reason, a permissive licence, and no install scripts if possible.

## Getting started

```sh
npm install
npm run dev        # API (watch mode) + Vite at http://localhost:5173
npm run check      # typecheck + tests + build; run before every pull request
```

Node.js 22.18+ is required. The server runs TypeScript directly with Node's
type stripping, so use only *erasable* TypeScript: no `enum`, no `namespace`,
no constructor parameter properties, and `import type` for type-only imports
(the compiler enforces this with `erasableSyntaxOnly` and
`verbatimModuleSyntax`). Import local files with their `.ts` extension.

## Tests

- Use `node:test`. Put tests in `tests/*.test.ts`.
- Use **mock providers and synthetic data only** (`tests/helpers.ts` has
  scripted providers and fictional notes). Tests must never call a real AI
  provider, the internet, or use real personal information.
- Security-relevant changes need a test that fails without the change.

## Adding an AI provider

1. Create `server/src/providers/<name>.ts` implementing `ProviderAdapter`
   using the provider's documented HTTP API (no SDKs needed).
2. Send the key in a header, never the URL. Map errors with `mapHttpError`.
   Detect truncation and refusals.
3. Register it in `providers/registry.ts` and the `ProviderId` type.
4. Add request-shape and error-mapping tests in `tests/providers.test.ts`
   against the local fake server.
5. Describe where data goes in `privacyNote`, README and PRIVACY.md.

## Pull request checklist

- [ ] `npm run check` passes.
- [ ] No new network destinations, telemetry or external assets.
- [ ] No secrets, personal data or real documents in code, tests or fixtures.
- [ ] User-facing text works in both casual and professional language mode
      (`client/src/copy.ts`).
- [ ] Docs updated (README, PRIVACY, SECURITY, THREAT_MODEL) if behaviour
      around data or security changed.
- [ ] `THIRD_PARTY_NOTICES.md` updated if dependencies changed.

## Reporting security issues

Do not open public issues for vulnerabilities. See [SECURITY.md](SECURITY.md).

## Licence

By contributing you agree that your contributions are licensed under the MIT
licence in [LICENSE](LICENSE).
