# Architecture — soroban-devkit-core

## Overview

`soroban-devkit-core` is a TypeScript library. It has no server, no daemon, no database. It is a pure collection of classes that wrap the Stellar SDK and expose higher-level abstractions for contract simulation, event decoding, contract monitoring, and binding generation.

Everything is stateless except `ContractMonitor`, which holds an internal polling loop and last-seen ledger cursor.

---

## High-Level Diagram

```
┌─────────────────────────────────────────────────────────┐
│                   Consumer (user code)                   │
│         (soroban-devkit-cli / dApp / scripts)            │
└───────────────────────┬─────────────────────────────────┘
                        │ imports
┌───────────────────────▼─────────────────────────────────┐
│                  soroban-devkit-core                     │
│                                                         │
│  ┌─────────────────┐   ┌─────────────────┐             │
│  │ ContractSimulator│   │  EventDecoder   │             │
│  └────────┬────────┘   └────────┬────────┘             │
│           │                     │                       │
│  ┌────────▼────────┐   ┌────────▼────────┐             │
│  │ ContractMonitor │   │ BindingGenerator│             │
│  └────────┬────────┘   └────────┬────────┘             │
│           │            ┌────────▼────────┐             │
│           │            │   ArgEncoder    │             │
│           │            └────────┬────────┘             │
│  ┌────────▼─────────────────────▼────────┐             │
│  │              types.ts                  │             │
│  │  NetworkConfig | ContractEvent |       │             │
│  │  SimulationResult | BindingOptions     │             │
│  └───────────────────────────────────────┘             │
└───────────────────────┬─────────────────────────────────┘
                        │ uses
┌───────────────────────▼─────────────────────────────────┐
│              @stellar/stellar-sdk                        │
│              rpc | xdr | Contract | Account               │
└───────────────────────┬─────────────────────────────────┘
                        │ HTTP/JSON-RPC
┌───────────────────────▼─────────────────────────────────┐
│                  Stellar RPC Node                        │
│     (testnet / mainnet / futurenet / local)              │
└─────────────────────────────────────────────────────────┘
```

---

## Conventions

### Network configuration

`ContractSimulator`, `ContractMonitor` and `BindingGenerator` all take a `Network | NetworkConfig` in their constructor. Pass a `Network` name (`"testnet"`, ...) to use the preset from `NETWORK_CONFIGS`, or a full `NetworkConfig` to use a custom RPC endpoint. An unknown name throws immediately via `resolveNetworkConfig()` in `types.ts`. Per-class sections below only note where their behaviour differs from this.

## Module Breakdown

### `types.ts`

The single source of truth for all shared types and constants. No logic lives here.

- `Network` — union type of supported network names
- `NetworkConfig` — RPC URL + network passphrase pair, plus optional auth headers for custom/paid RPC providers
- `NETWORK_CONFIGS` — hardcoded map of `Network → NetworkConfig`
- `ContractEvent` — normalized event shape (raw XDR + decoded fields)
- `SimulationResult` — result shape returned by `ContractSimulator`
- `SimulationCall` — one call in a sequence passed to `ContractSimulator.simulateSequence()`
- `BindingGeneratorOptions` — configuration for `BindingGenerator`

**Rule:** No class or function is imported into `types.ts`. It imports nothing from this package.

---

### `simulator.ts` — `ContractSimulator`

**Responsibility:** Build a transaction, call `simulateTransaction` on the RPC node, and return a normalized `SimulationResult`. Never submits a transaction.

**Flow:**
```
simulate(contractId, method, args, caller)
  │
  ├─ getAccount(caller)          → fetch current sequence number
  ├─ build Transaction           → TransactionBuilder + Contract.call()
  ├─ server.simulateTransaction  → Stellar RPC call
  └─ normalize response          → SimulationResult
```

**Error handling:** All RPC errors and simulation failures are caught and returned as `{ success: false, error: string }` — never thrown to the caller. The catch block uses `extractErrorMessage` (public, tested in isolation) rather than `error instanceof Error ? error.message : String(error)`, which degraded to the literal string `"[object Object]"` for anything thrown that isn't a real `Error` — confirmed live: `@stellar/stellar-sdk/contract`'s `Client.from()` throws a plain `{ code, message }` object for a non-existent contract. `ContractMonitor.extractErrorMessage` (used by `emitError`) fixes the identical gap there.

**Return value:** On success, `result.returnValue` holds the invocation's return value decoded via `EventDecoder.scValToJs` (the RPC response's `result.retval`, an `xdr.ScVal`) — `undefined` if the call wasn't an invocation (no `result` field). `ContractSimulator` holds an `EventDecoder` instance for this rather than duplicating the ScVal→JS type mapping.

**Restore-required responses:** if the simulation determined the call would only succeed after archived contract data is restored, the RPC response is a `SimulateTransactionRestoreResponse` carrying a `restorePreamble: { minResourceFee, transactionData }` — everything needed to build a `RestoreFootprintOp`. This used to be discarded entirely: `normalizeResponse` just returned a dead-end `{ success: false, error: "...needs restoration..." }` with no way to act on it, forcing a caller who actually wanted to restore and retry to drop down to the raw Stellar SDK themselves — defeating this library's "no code required" purpose. `normalizeRestoreResponse` (public, tested in isolation like `normalizeSuccessResponse`) now sets `needsRestore: true` and `restoreFee` (the preamble's `minResourceFee`) on the result, and keeps the full response on `rawResult` so `restorePreamble.transactionData` is still reachable for a caller who wants to build and submit the restore operation themselves — actually submitting it stays out of scope for this simulate-only library.

**Muxed (M...) callers:** `ArgEncoder` correctly encodes an `M...` muxed address as a contract call *argument* (see `encoder.ts`), which makes it a natural thing for someone to also try as `caller` — but a muxed address can't be a transaction's *source account*. `fetchSequenceNumber` previously let this reach `server.getAccount()` directly, which rejected it with a raw strkey-decoding error (`invalid version byte. expected 48, got 96`) that gives no indication what's wrong or what to do about it — confirmed live before fixing. It's now checked explicitly first, with a clear error naming the actual problem.

**Disambiguating "Account not found" (2026-11-04):** `server.getAccount()` catches every failure underneath it — a real missing account, a DNS failure, a connection refused, a timeout — and rethrows all of them as the identical `"Account not found: <key>"` message, discarding which one actually happened (confirmed directly: the thrown error carries no `.cause`, only `stack`/`message`; and a totally unreachable RPC host produces word-for-word the same message as a real 404). A typo'd `--rpc-url` was reported as "your account doesn't exist" instead of "the endpoint is unreachable". `fetchSequenceNumber` now routes that exact message through `disambiguateAccountNotFound`, which probes `server.getHealth()` (not `getLatestLedger()` — see the `ContractMonitor` section above for why) to tell a genuinely missing account apart from an unreachable RPC, and rewrites the message only in the latter case. Adds one extra round trip solely to that failure path — never to a successful call or an unrelated error shape.

**State:** Stateless. A new `rpc.Server` instance is created per `ContractSimulator` instance.

**Cost/footprint fields:** `footprint` is `{ diskReadBytes, writeBytes, instructions }` from `response.transactionData.build().resources()`. `cost` is `{ minResourceFee }` (stroops, from `response.minResourceFee`) — the RPC response's old `cost.cpuInsns`/`cost.memBytes` fields (and `resources().readBytes()`, renamed `diskReadBytes()`) no longer exist as of the current Soroban RPC protocol; confirmed against a live testnet response, not just the SDK's types.

**`simulateSequence(calls, options?)`:** Calls `simulate()` for each entry in order, collecting results. Each call is independent — a simulation never commits anything on-chain, so there's no real state to chain between steps; this is for checking "would each of these calls succeed, and what would they cost" before submitting any of them for real, not for atomically composing them into one transaction. Stops at the first failing call by default (`{ stopOnFailure: true }`); pass `{ stopOnFailure: false }` to run every call regardless.

---

### `decoder.ts` — `EventDecoder`

**Responsibility:** Convert raw base64 XDR `ContractEvent` topics and data into plain JavaScript values.

**Flow:**
```
decode(event)
  │
  ├─ event.topics.map(t => decodeScVal(xdr.ScVal.fromXDR(t, 'base64')))
  ├─ decodeScVal(xdr.ScVal.fromXDR(event.data, 'base64'))
  └─ return enriched ContractEvent with decodedTopics + decodedData
```

**`decodeScVal` type map:**

| XDR Type     | JavaScript Type |
|--------------|----------------|
| `scvBool`    | `boolean`       |
| `scvVoid`    | `null`          |
| `scvU32/I32` | `number`        |
| `scvU64/I64` | `string`        |
| `scvTimepoint/Duration` | `string` (unix seconds, same as u64) |
| `scvU128/I128` | `string`      |
| `scvU256/I256` | `string`      |
| `scvAddress` | `string` (G.../C.../M...) |
| `scvSymbol`  | `string`        |
| `scvString`  | `string`        |
| `scvBytes`   | `string` (hex)  |
| `scvVec`     | `unknown[]`     |
| `scvMap`     | `Record<string, unknown>` |
| `scvError`   | `string` (`"Error(Contract, #N)"` or `"Error(Type, Code)"` — the exact format the Stellar CLI itself prints) |

**`scvError` decoding:** a contract-defined error (`ScError::Contract(u32)`) decodes to `"Error(Contract, #N)"`, where `N` is that contract's own error enum discriminant; every other `ScError` variant is a host-level error, decoding to `"Error(Type, Code)"` named after its XDR union arm (e.g. `"Error(WasmVm, MissingValue)"`). This used to fall through to `"[unsupported: scvError]"`, silently losing the actual error — not a theoretical gap: `scvError` genuinely shows up in a real diagnostic event's topics for any failed invocation (confirmed live against testnet: simulating a call to a non-existent method produces a diagnostic event topic that decodes to exactly `"Error(WasmVm, MissingValue)"`, matching what the Stellar CLI prints for the same failure).

**Map key stringification:** object keys must be strings, so every decoded map key is stringified. A primitive key (Symbol/String/Address/number/bigint string/bool/null) uses plain `String()` coercion, giving clean keys like `"amount"`. A non-primitive key (a decoded `scvVec`/`scvMap` used as a map key) uses `JSON.stringify` instead — bare `String()` collapsed distinct structures to the same text (e.g. both `[1, 2]` and `["1,2"]` stringify to `"1,2"`), silently dropping one of the two entries with no error or warning. Confirmed live with exactly that fixture before fixing it.

**State:** Stateless. Safe to use as a singleton.

---

### `encoder.ts` — `ArgEncoder`

**Responsibility:** The inverse of `EventDecoder` — convert plain JavaScript values into XDR `ScVal`, so callers never need to import the Stellar SDK just to build contract call arguments.

**Flow:**
```
encode(value)
  │
  ├─ infer a type from the JS value's shape (no contract spec consulted)
  └─ construct the matching xdr.ScVal
```

**Type inference:**

| JS value | Inferred XDR type |
|----------|-------------------|
| `boolean` | `scvBool` |
| `null` | `scvVoid` |
| safe i32 integer | `scvI32` |
| `G...`/`C...`/`M...` string | `scvAddress` (M... is a muxed account — `tryEncodeAddress` previously only recognized 56-char G.../C... strings, so a 69-char M... address silently fell through to `scvString` instead) |
| digit string (e.g. `"1000000"`) | `scvI128` |
| short `[A-Za-z0-9_]` string | `scvSymbol` |
| other string | `scvString` |
| array | `scvVec` (each element encoded recursively) |
| `{ $u32: n }` / `{ $u64: n }` / `{ $u128: n }` / `{ $u256: n }` | `scvU32` / `scvU64` / `scvU128` / `scvU256` — explicit unsigned escape hatch, see below |
| plain object | `scvMap` (keys as `scvSymbol`, values recursively) |

Throws for values with no sensible inferred type (`undefined`, non-integer numbers, numbers outside i32 range, functions), and for a plain object whose key isn't a valid Symbol (1-32 characters from `[A-Za-z0-9_]`) — string *values* already went through this same check via `encodeString`, but object keys skipped it entirely until this was fixed: `encode()` would build an apparently-valid `ScVal` for an invalid key, and the failure only surfaced much later inside `toXDR()` with an opaque, unrelated-looking error (`"XDR Write Error: got N bytes, max allowed is 32"`, no mention of which key or that it's even about a map key).

**i128 range checking:** a digit string outside `[i128::MIN, i128::MAX]` used to fall straight through to `bigIntToInt128Parts`, which let the underlying `js-xdr` library throw an opaque `RangeError: bigint value ... for i64 out of range [...]` — technically safe (it always throws rather than silently truncating, since an out-of-range value's `hi` half always overflows `Int64` too), but inconsistent with every other range check in this file, which all give a clear `ArgEncoder: ...` message. `encodeString` now checks the range itself first and throws that same clear error, suggesting the `$u128`/`$u256` hints if the value was meant to be unsigned.

**Unsigned/wider integer types:** without a contract spec, `ArgEncoder` cannot *infer* that a plain number or digit string should be `u32`/`u64`/`u128` rather than `i32`/`i128` — it always defaults to the signed variant. Soroban's host requires an exact `ScVal` type match, so calling a function whose declared parameter type is unsigned (very common for ids, counts, and thresholds — see e.g. `dao-voting.get_proposal(id: u32)` or `multisig.initialize(threshold: u32)` in `soroban-devkit-contracts`) with the default inference fails with a `WasmVm`/`UnreachableCodeReached` host trap rather than a clear encoding error. Confirmed live against testnet, both the failure and the fix below. `{ $u32: n }`/`{ $u64: n }`/`{ $u128: n }`/`{ $u256: n }` — a JSON-safe, single-key escape hatch — forces the unsigned variant explicitly; see `tryEncodeUnsignedHint` and its docstring in `encoder.ts`. Confirmed against the same live call.

**State:** Stateless. Safe to use as a singleton.

---

### `monitor.ts` — `ContractMonitor`

**Responsibility:** Poll the Stellar RPC `getEvents` endpoint on a configurable interval, filter results, decode events, and emit them to registered callbacks.

**Flow:**
```
start()
  │
  ├─ getHealth()                 → set lastLedger cursor
  └─ schedulePoll() → resolvePollingIntervalMs() → setTimeout(runPollCycle, interval)
       │
       └─ runPollCycle()
            ├─ server.getEvents({ startLedger: lastLedger + 1, filters })
            ├─ update lastLedger cursor
            ├─ for each event → normalize to ContractEvent
            ├─ EventDecoder.decode(event)   [if decode: true]
            ├─ emit to eventCallbacks[]
            └─ schedulePoll() again

stop()
  └─ clearTimeout, set running = false
```

**Adaptive polling interval (`resolvePollingIntervalMs`):** if `options.pollingIntervalMs` is set, it's used as-is — no RPC call. Otherwise, each cycle calls `getHealth()` and calibrates against the *previous* cycle's sample: `msPerLedger = (closeTimeB - closeTimeA) / (sequenceB - sequenceA)`, clamped to `[2000, 30000]`ms (`computeAdaptiveIntervalMs`, pure and testable in isolation). Falls back to a 5000ms default with no prior sample at all.

If the ledger sequence didn't advance between two samples, the *previous real calibration* is kept rather than reset to the 5000ms default. Measured against real testnet traffic: ledger close cadence (~5-6s) sits close enough to the 5000ms default that this isn't the rare case the comment here used to claim — it happens routinely at the default rate. Resetting to 5000ms every time would discard a real 6000ms calibration for a guess that's itself likely to land early again, causing jitter instead of settling near the true cadence.

**A mid-session `getHealth()` failure must not kill polling (2026-11-07):** `schedulePoll()` makes its own RPC call via `resolvePollingIntervalMs()` on every cycle, not just at startup, so the same kind of transient failure `fetchAndEmitEvents()` already survives (and reports via `emitError`) can happen here too. It didn't used to be handled the same way: `runPollCycle()` called `schedulePoll()` again via `.finally(() => void this.schedulePoll())`, discarding the returned promise, and `schedulePoll()` had no try/catch of its own around the RPC call. A failure there bypassed `emitError` entirely and surfaced as a bare unhandled promise rejection — confirmed reproducible every time, not intermittent — silently stopping all future polling with no `error` event ever firing, the opposite of what every other RPC call site in this class already does. `schedulePoll()` now catches its own `resolvePollingIntervalMs()` failure, reports it via `emitError`, and falls back to `DEFAULT_POLL_MS` so the next cycle still gets scheduled; `runPollCycle()` also catches `schedulePoll()`'s own promise as defense in depth.

**Why `getHealth()`, not `getLatestLedger()` (2026-11-04):** both `resolvePollingIntervalMs()` and `resolveStartLedger()` used to call `getLatestLedger()`. That method parses a `headerXdr` blob through `@stellar/js-xdr`, which started throwing `XDR Read Error: unknown StellarValueType member for value 3` against real current testnet — confirmed live, reproducible every time, not intermittent — because the pinned `@stellar/stellar-sdk` version can't decode a `StellarValueType` variant the network now actually produces. This broke every default (no `--interval`) `sdev monitor` invocation outright: the very first `resolvePollingIntervalMs()` call threw, nothing upstream caught it, and the process died with a blank error. `getHealth()` reports the same `latestLedger` sequence and close time as plain JSON fields — no XDR parsing — so it's unaffected. This is the same root cause tracked as a deferred `@stellar/stellar-sdk` v17 migration in `CHANGELOG.md`'s Known Issues, except this is now a live functional break, not just a security-advisory concern.

`GetLatestLedgerResponse.closeTime` (unix seconds, as a string) is properly declared as of `@stellar/stellar-sdk` 15+ — earlier versions' types omitted it despite the live RPC response always including it, which required a narrow local cast; no longer needed after the 2026-09-12 SDK upgrade. `GetHealthResponse.latestLedgerCloseTime` has the same gap today — the SDK's own `.d.ts` still omits it even though the real runtime response always includes it — so `monitor.ts` casts it locally the same way.

**`buildEventFilters()` with both narrowings set at once (2026-12-09):** the 2026-10-?? fix below only ever verified a topics-only filter (no `contractIds`) live; the combined case — `contractIds` *and* `eventFilter` both set — had never actually been checked against the real RPC. Verified now: emitted a real `timepoint_event` from `event-rich`, then queried `getEvents` with both narrowings set in the one filter object `buildEventFilters()` builds — got back exactly that one event, correctly excluding the `duration_event` emitted in the same transaction. The two narrowings do combine correctly as one filter, not two the RPC silently ORs or ignores one of.

**`eventFilter` now accepts an array, not just a single name (2026-12-14):** `contractIds` has always been `string[]`, so `eventFilter: string` was the one asymmetry left in this option set — watching for several event names at once meant running several separate `ContractMonitor` instances. `eventFilter` now accepts `string | string[]`; `buildEventFilters()` builds one `topics` entry per name rather than one entry containing every name, since `EventFilter.topics` (`string[][]`) ORs its entries together — a single entry listing multiple symbols would require all of them on the same topic position of the same event at once, which no event has. Verified live: emitted six differently-named events in one transaction (`emit_primitive_types`), queried with `eventFilter: ["u32_event", "bool_true"]`, and got back exactly those two, correctly excluding the other four from the same transaction.

**A real caveat found while verifying the above, not a bug in this library:** querying `getEvents` with a `startLedger` far behind `latestLedger` (tens of thousands of ledgers, well within the RPC's own stated retention window) intermittently returned zero events for a real, confirmed-existing match — then returned it correctly moments later from the exact same narrow range, and inconsistently across different wide ranges with no clean threshold. This looks like public-RPC-provider behavior (multi-node load balancing with inconsistent per-node indexing depth, most likely), not something `buildEventFilters()`/`fetchAndEmitEvents()` can detect or correct from the response shape alone — a `0`-event response is indistinguishable from "a quiet contract" and from "this node hasn't indexed that far back yet." Worth knowing if `--start-ledger` (far in the past) ever seems to silently miss events: retrying, or picking a closer `--start-ledger`, may simply be the fix, not a bug report.

**State:** Stateful. Holds:
- `running: boolean`
- `lastLedger: number` — cursor to avoid re-processing events
- `pollTimer` — timeout handle
- `lastLedgerSample?: { sequence, closeTimeMs }` — for adaptive interval calibration
- `lastIntervalMs?: number` — the last real calibration, kept when a poll's ledger sequence doesn't advance instead of resetting to the 5000ms default
- `eventCallbacks[]` / `errorCallbacks[]` — registered listeners

**Concurrency:** Single polling loop. The next poll only starts after the current one completes (via `.finally()`), preventing overlapping requests.

**Cursor advances on empty polls:** `lastLedger` used to move only when events arrived. On a quiet contract the cursor never moved, so once the RPC's event-retention window rolled past it, every later poll failed with an out-of-range `startLedger` error — forever, with no recovery short of restarting the monitor. An empty response now advances the cursor to the RPC's reported `latestLedger` (never backwards). Nothing is skipped: everything up to `latestLedger` was already searched.

**Per-event isolation:** `fetchAndEmitEvents()` wraps each event's build/decode/emit in its own try/catch. Without this, one throwing event callback would propagate out of the `for` loop and abort every later event in the same batch too — including ones unrelated to the failure — and since `lastLedger` is advanced before the loop runs (it reflects what the RPC reported, not local processing success), those dropped events could never be recovered by a later poll either. A per-event failure is now reported via the `error` callback instead, and processing continues with the next event.

---

### `bindings.ts` — `BindingGenerator`

**Responsibility:** Fetch a deployed contract's on-chain spec and generate a TypeScript class with one typed method per contract function.

**Flow:**
```
generate()
  │
  ├─ Client.from({ contractId, rpcUrl, networkPassphrase })
  │    (stellar-sdk's Client fetches the contract instance, WASM, and
  │     parses its embedded contractspecv0 section into ScSpecEntry[])
  ├─ client.spec.funcs()             → function name, inputs, outputs
  ├─ buildBindings(contractId, funcs) → pure codegen, testable without a network call
  │    └─ scSpecTypeToTs(type)       → maps each ScSpecTypeDef to a TS type
  └─ write .ts file to outputDir
```

`scSpecTypeToTs` previously had no case for `scSpecTypeMuxedAddress` (a real, decodable M... address type) — it fell through to the literal TypeScript type `unknown`, inconsistent with `scSpecTypeAddress` and every other address-like type, which map to `string`. Now mapped the same as `Address`.

`network` follows the shared network convention (see [Conventions](#conventions)). Auth headers are the one exception: `Client.from()`'s `ClientOptions` has no headers field, so `NetworkConfig.headers` is silently not used here (it is respected by `ContractSimulator` and `ContractMonitor`).

`outputPath()` is a public getter for the exact path `write()` writes to (`{outputDir}/{contractId.slice(0,8)}_bindings.ts`), so a caller reporting where the file landed (e.g. the CLI's success message) reads the real path from one source instead of re-deriving the naming convention independently, which could otherwise drift silently out of sync.

Each generated method appends a synthetic `callerAddress: string` parameter (the signer passed to `simulate()`), named to avoid colliding with a genuine contract input called `caller` — several contracts in this project's own `contracts/` workspace declare exactly that (e.g. `access-control.grant_role`, `escrow.release`). A collision would otherwise silently emit a TypeScript file with a duplicate parameter name. If a contract input is itself named `callerAddress`, `buildMethod` throws a clear error at generation time instead.

`argExpression(argName, type)` wraps a `u32`/`u64`/`u128`/`u256`/`i64`/`i256`/`Timepoint`/`Duration`/`Bytes`/`BytesN`/`String`-typed argument in the matching `ArgEncoder` hint (`$u32`, `$i64`, `$timepoint`, `$bytes`, `$string`, etc.) before passing it to `encodeArgs()` — the spec is the one place this generator actually knows an argument's true type, so it should never rely on `ArgEncoder`'s default inference (`i32` for a plain number, `i128` for a digit string, `Symbol` for a short alphanumeric string) the way hand-written code has to. Without this, a generated binding for any of those types would silently produce a call that traps, or for `Bytes`/`BytesN`/`String`, a call that silently sends the wrong `ScVal` (`scvSymbol`/`scvString` for `Bytes`/`BytesN`; `scvSymbol`/`scvI128` for `String`). The `String` case was found live, not inferred: `dao-voting.propose(description: String, ...)` traps on `"upgrade_treasury"`, a perfectly ordinary proposal description, because it's short and alphanumeric enough to infer as `scvSymbol`. Verified by compiling and running actual generated bindings against a live deployed contract — `dao-voting.get_proposal` for the `u32` case, not just the unit tests. The `Bytes`/`BytesN` case sat unverified against anything real for a while, since none of this project's own sample contracts take one as a parameter except `upgradeable.upgrade(new_wasm_hash: BytesN<32>)`; confirmed on 2026-10-30 against that real deployment: a simulated `upgrade()` call with the real 32-byte wasm hash of the currently-deployed contract succeeds with the `{ $bytes: ... }` hint and traps with `UnreachableCodeReached` without it, generated-binding code included (`this.encoder.encodeArgs([{ $bytes: new_wasm_hash }])`), matching the unit tests exactly. Each wider type was added after `scSpecTypeToTs` (the type-mapping switch) was found to already handle it while `argExpression`'s own switch didn't yet — a fresh parameter of that type would silently fall through to the unwrapped `default` case. `argExpression` unwraps one level of `Option<T>` before switching, matching what `scSpecTypeToTs` already does to produce `T | undefined` — otherwise an `Option<u32>` (etc.) hit the exact same unwrapped-default gap, just one level deeper.

Same gap, found one level deeper still (2026-11-11): a `Vec<T>` parameter fell to that same unwrapped `default` case, passing the whole array through with no hint at all. `ArgEncoder.encode()`'s own array handling then infers each element independently with no spec to consult — a `Vec<u32>`'s elements got the same `scvI32` default a bare `u32` scalar used to get before its hint existed. `argExpression` now recurses into `Vec<T>`'s element type and, if that element type needs a hint, emits `${argName}.map((v) => (${elementHint}))` instead of the bare array name; a `Vec<Address>` (this project's only real example, `multisig.initialize`'s `signers`) still passes through unwrapped since `Address` needs none. The recursion composes for `Vec<Option<T>>` and nested `Vec<Vec<T>>` for free. No sample contract in this workspace currently takes a `Vec` of a *hinted* type as a parameter, so that case is still verified against hand-built XDR fixtures only (this project's normal practice for `BindingGenerator`, per the note below) rather than a live deployment. The unhinted `Vec<Address>` case did get a live check (2026-12-08, in `soroban-devkit-contracts`' `ADDRESSES.md`): generated real bindings for `multisig`'s deployed contract and called `initialize(signers, threshold, ...)` with the exact `encodeArgs([signers, { $u32: threshold }])` pattern the generated code emits — reached the real contract and got back `Error(Contract, #1)`, not an encoding-level trap.

Same gap again, found the same day in a sibling spec shape: a `Tuple` is encoded exactly like a `Vec` at the value level (Soroban has no distinct XDR value type for it — `ArgEncoder.encode()`'s `Array.isArray` branch handles a JS array for either one identically), so each tuple *position* needs its own hint the same way a `Vec`'s elements do, not one hint for the whole tuple (positions can have different types, unlike a `Vec`'s uniform element type). `argExpression` now maps each position to `${argName}[i]`, recurses per position, and only wraps the result in a `[...]` literal if at least one position actually needed a hint — a `Tuple<Address, Bool>` still passes through as the bare variable. No sample contract takes a `Tuple` parameter either, so this is also verified only against hand-built XDR fixtures.

One more composite type, same underlying gap: a `Map<K, V>`'s values go through `ArgEncoder.encodeObject()`'s own per-value inference, exactly like `Vec`/`Tuple` elements do — a `Map<Symbol, u32>`'s values got the same unhinted-default treatment. Keys (`Symbol`/`String`/`Address` in every real case) never need a hint, so `argExpression` only touches values: `Object.fromEntries(Object.entries(${argName}).map(([k, v]) => [k, ${valueHint}]))`, or the bare variable unchanged when the value type needs no hint. No sample contract takes a `Map` parameter either — same fixture-only verification as `Vec`/`Tuple`.

**Current state:** Full for primitive types, collections (`Vec`, `Map`, `Option`, `Tuple`), and `Address`/numeric/string types — each maps to a real TypeScript type. Struct/union/enum UDTs map to `any` (with the type name kept in a comment) since fully typing them means also generating their definitions, which is a separate, larger feature.

**State:** Stateless after construction. Writes to disk as a side effect.

---

### `validation.ts`

Pure strkey validation helpers — a single exported function, `isValidContractId(value)`, wrapping `@stellar/stellar-sdk`'s `StrKey.isValidContract`. Checks length, base32 alphabet, version byte, and checksum; does not check that a contract is actually deployed there.

Added because a config value or CLI flag that merely *looks* like a `C...` ID (56 characters, starts with `C`) is not necessarily a valid one — base32 excludes `0`/`1`/`8`/`9`, and even an all-valid-alphabet string can fail the checksum. `sdev.config.json`'s `aliases`/`contracts` fields previously accepted exactly such a string as "valid shape" with no way to catch the mistake short of a failed RPC call much later.

**State:** None. No network access.

---

## Data Flow: End to End

```
User calls ContractMonitor.start()
        │
        ▼
Stellar RPC getEvents (JSON-RPC over HTTPS)
        │
        ▼
Raw event: { topics: string[], data: string }  ← base64 XDR
        │
        ▼
EventDecoder.decode()
  xdr.ScVal.fromXDR(topic, 'base64') → decodeScVal()
        │
        ▼
ContractEvent: { decodedTopics: unknown[], decodedData: unknown }
        │
        ▼
User callback: (event: ContractEvent) => void
```

---

## Adding a New Module

1. Create `src/your-module.ts`
2. Export your public class/function from `src/index.ts`
3. Add any new shared types to `src/types.ts`
4. Write tests in `tests/your-module.test.ts`
5. Update this document

---

## Dependencies

| Package | Why |
|---------|-----|
| `@stellar/stellar-sdk` | Core Stellar/Soroban primitives — XDR, RPC client, transaction builder |
| `axios` | HTTP fallback for environments where `fetch` is unavailable (peer dependency of `@stellar/stellar-sdk`) |

No framework dependencies. No build plugins. TypeScript compiled to CommonJS via `tsc`.

---

## Testing Strategy

- **Unit tests** — `EventDecoder` and `BindingGenerator` are tested with mocked XDR fixtures
- **Integration tests** — `ContractSimulator` and `ContractMonitor` are tested against testnet using the contracts in `soroban-devkit-contract`
- **No mocking of the Stellar SDK** — we test against real XDR to catch encoding regressions early
- **Generated bindings compile check** — CI (`npm run check:bindings`) generates bindings for a known spec fixture and runs `tsc --noEmit` against the output, so the pipeline fails if `BindingGenerator` ever emits TypeScript that does not compile

Test runner: Jest with `ts-jest`.
