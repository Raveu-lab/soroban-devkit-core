# Contributing to soroban-devkit-core

This project is open source and welcomes contributions from the Stellar developer community.

Please review our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.

---

## Getting Started

### Prerequisites

- Node.js >= 20 (matches `package.json`'s `engines` field — required by `@stellar/stellar-sdk`, not an arbitrary choice here)
- npm >= 9

### Setup

```bash
git clone https://github.com/Raveu-lab/soroban-devkit-core
cd soroban-devkit-core
npm install
npm run build
npm test
```

---

## Coding Convention — Test-Driven Development (TDD)

This project follows **strict TDD**. Every contribution must follow this cycle:

```
1. Write a failing test that describes the behaviour you want
2. Write the minimal implementation to make the test pass
3. Refactor — clean up without changing behaviour
4. Repeat
```

**No implementation code is accepted without a corresponding test.**

### What this looks like in practice

Write the test first:

```ts
// tests/decoder.test.ts
it("decodes a u32 integer", () => {
  const event = makeEvent([], makeU32Xdr(42));
  expect(decoder.decode(event).decodedData).toBe(42);
});
```

Run it — it should fail:

```bash
npm test
# FAIL — expected 42 but received undefined
```

Then implement:

```ts
// src/decoder.ts
case xdr.ScValType.scvU32():
  return val.u32();
```

Run again — it should pass:

```bash
npm test
# PASS
```

---

## SOLID Principles

Every class and function in this codebase follows SOLID:

- **Single Responsibility** — one class does one thing. `EventDecoder` decodes. `ContractSimulator` simulates. Neither does both.
- **Open/Closed** — extend behaviour through new methods or subclasses, not by modifying existing ones
- **Liskov Substitution** — if you subclass, the subclass must behave correctly everywhere the parent is used
- **Interface Segregation** — keep interfaces small and focused
- **Dependency Inversion** — depend on abstractions (`NetworkConfig`) not concrete implementations

---

## Code Standards

- **Small, focused methods** — each method does one thing. Name it after what it does: `decodeTopics`, `buildTransaction`, `normalizeResponse` — not `process` or `handle`
- All public classes and methods must have JSDoc comments
- No `any` types without a comment explaining why
- Error paths must return structured errors — never throw to the caller
- See [ARCHITECTURE.md](ARCHITECTURE.md) for module-level rules

### Why TypeScript strict mode

`tsconfig.json` sets `"strict": true`, which turns on checks such as `strictNullChecks` and `noImplicitAny`. This library decodes XDR and RPC responses whose shape varies at runtime, so the compiler needs to flag a missing field or an unhandled `undefined` before a user hits it.

An explicit `any` cast still compiles under strict mode, but it switches those checks off for everything the value touches. That's why a seemingly safe `any` gets questioned in review (and triggers a `no-explicit-any` lint warning). Prefer `unknown` plus a type guard, or the SDK's own types; if `any` is truly unavoidable, add a comment explaining why.

`npm test` only transpiles and does not type-check, so run `npm run build` to see strict-mode errors. The build covers `src/` only, not `tests/`.

---

## Development Workflow

For performance-sensitive changes to `ArgEncoder.encode()`, build the package and run `node scripts/bench-encoder.js` before and after the change to compare its reported ops/sec. The benchmark is standalone and is not part of the Jest suite.

```bash
# Watch mode — recompiles on save
npm run dev

# Run tests
npm test

# Lint
npm run lint

# Format
npm run format
```

**Important:** Build output (`dist/`, `coverage/`, `.tsbuildinfo`) must never be committed. The `.gitignore` excludes these directories, and CI enforces this with a git-tracked-artifacts check that fails if any are accidentally staged.

---

## Picking Up an Issue

1. Browse [open issues](https://github.com/Raveu-lab/soroban-devkit-core/issues)
2. Issues tagged `good first issue` are beginner-friendly
3. Comment on the issue to claim it before starting work
4. One issue per contributor at a time

---

## Pull Request Guidelines

- One PR per issue
- Tests must be written before or alongside implementation — not after
- All tests must pass before opening a PR: `npm test`
- Reference the issue number in the PR title: `fix: handle scvU256 in EventDecoder (#42)`
- Keep PRs focused — no unrelated changes

### CHANGELOG entries

Every PR that changes behavior needs a `CHANGELOG.md` entry under `## Unreleased`, in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style. A good entry states the real impact, not just the mechanical change — here's a real example from this file:

> `isValidContractId()` — checks a string against Stellar's real strkey rules for a `C...` contract ID (length, base32 alphabet, version byte, checksum) via `StrKey.isValidContract`. Added after reviewing an external CLI PR whose example config used two 56-character, `C`-prefixed placeholders that are not valid strkeys (base32 excludes `0`/`1`/`8`/`9`, and even an all-valid-alphabet string can still fail the checksum) — nothing in this library or the CLI's own `sdev config validate` could have caught that, since the existing shape check only confirms a value is a string.

What makes it good: it says *why* the change matters (a real bug it would have caught) rather than only describing the mechanical addition.

---

## Questions

Open a [GitHub Discussion](https://github.com/Raveu-lab/soroban-devkit-core/discussions) for questions that aren't bug reports or feature requests.
