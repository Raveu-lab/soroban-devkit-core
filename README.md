# soroban-devkit-core

> The core TypeScript library powering the Soroban DevKit ecosystem.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![npm version](https://img.shields.io/npm/v/@soroban-devkit/core)](https://www.npmjs.com/package/@soroban-devkit/core)
[![CI](https://github.com/Raveu-lab/soroban-devkit-core/actions/workflows/ci.yml/badge.svg)](https://github.com/Raveu-lab/soroban-devkit-core/actions)

**▶ See it working:** `npm run build && node examples/walkthrough.js` — a read-only tour of all five classes against live testnet contracts. Source: [`examples/walkthrough.js`](examples/walkthrough.js).

---

## What is this?

Building on Soroban means dealing with raw XDR blobs, manual transaction simulation, and writing the same boilerplate over and over to watch a contract for events. `soroban-devkit-core` eliminates that.

It is the engine underneath the Soroban DevKit — a focused, well-tested TypeScript library that gives you:

- **ContractSimulator** — simulate any Soroban contract call locally, inspect resource footprint and cost before ever touching the network. Use this when you want to preview what a call would cost or return without submitting a transaction.
- **EventDecoder** — decode raw base64 XDR contract events into typed, human-readable JSON automatically
- **ContractMonitor** — poll any set of contracts for real-time events with filtering and auto-decode built in. Use this when you want to react to on-chain activity as it happens, rather than inspecting a single call result.
- **BindingGenerator** — read a deployed contract's on-chain WASM spec and generate strongly-typed TypeScript bindings
- **ArgEncoder** — turn plain JS values (numbers, strings, arrays, objects) into typed `xdr.ScVal` contract arguments, without touching the Stellar SDK yourself

No indexer to run. No hosted service to depend on. Just a library you install and use.

---

## Why it exists

Soroban is Stellar's smart contract platform. It is powerful, well-designed, and production-ready. But the developer experience tooling around it is still catching up.

Developers coming from Ethereum have Hardhat, Foundry, and Ethers. They get simulation, event decoding, and typed contract bindings out of the box. Soroban developers today hand-roll all of this.

`soroban-devkit-core` is the first step toward closing that gap — a composable, open-source foundation that any Stellar developer can build on.

---

## Installation

Not yet published to npm — `npm install @soroban-devkit/core` will 404 until it is. Until then, build it from source:

```bash
git clone https://github.com/Raveu-lab/soroban-devkit-core.git
cd soroban-devkit-core
npm install
npm run build
```

Requires Node.js >= 20.0.0 (matches `package.json`'s `engines` field and the real requirement of `@stellar/stellar-sdk` ^15.1.0, the version this project actually depends on).

### Supported `@stellar/stellar-sdk` Version

- **Declared range (`package.json`):** `@stellar/stellar-sdk` `^15.1.0` (major version `15.x`).
- Newer major releases (e.g., `16.x+`) are not covered by this dependency range and should be verified against the test suite before upgrading.

---

## Quick Start

### Simulate a contract call

> See [`examples/simulate.ts`](examples/simulate.ts) for a runnable version.

```ts
import { ContractSimulator, ArgEncoder } from "@soroban-devkit/core";

const simulator = new ContractSimulator("testnet");
const encoder = new ArgEncoder();

const result = await simulator.simulate(
  "CXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX", // contract ID
  "transfer",                                                        // method name
  encoder.encodeArgs(["GABC...", "GXYZ...", "1000000"]),
  "GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"  // caller address
);

if (result.success) {
  console.log("Return value:", result.returnValue); // decoded, e.g. "1000000" or a plain object
  console.log("Min resource fee (stroops):", result.cost.minResourceFee);
  console.log("Instructions:", result.footprint.instructions);
} else {
  console.error("Simulation failed:", result.error);
}
```

### Check a multi-step flow before submitting any of it

```ts
const results = await simulator.simulateSequence([
  { contractId: "CTOKEN...", method: "approve", args: [...], caller: "GXXXX..." },
  { contractId: "CDEX...", method: "swap", args: [...], caller: "GXXXX..." },
]);
// Each call is simulated independently against current ledger state — this
// checks "would each step work and what would it cost", not "run this as
// one atomic on-chain transaction". Stops at the first failure by default.
```

### Decode contract events

> See [`examples/decode-event.ts`](examples/decode-event.ts) for a runnable version.

```ts
import { EventDecoder } from "@soroban-devkit/core";

const decoder = new EventDecoder();
const decoded = decoder.decode(rawEvent);

console.log(decoded.decodedTopics); // ['transfer', 'GABC...', 'GXYZ...']
console.log(decoded.decodedData);   // { amount: '1000000' }
```

### Monitor a contract in real-time

> See [`examples/monitor.ts`](examples/monitor.ts) for a runnable version.

```ts
import { ContractMonitor } from "@soroban-devkit/core";

const monitor = new ContractMonitor("testnet");

monitor
  .watch({
    contractIds: ["CXXXXXX..."],
    eventFilter: "transfer",
    pollingIntervalMs: 3000,
  })
  .on("event", (event) => {
    console.log(`[Ledger ${event.ledger}]`, event.decodedTopics);
  })
  .on("error", (err) => console.error(err));

await monitor.start();
```

### Generate TypeScript bindings

```ts
import { BindingGenerator } from "@soroban-devkit/core";

const gen = new BindingGenerator({
  contractId: "CXXXXXX...",
  outputDir: "./generated",
  network: "testnet",
});

await gen.generate();
// Outputs: ./generated/CXXXXXX_bindings.ts
```

### Encode arguments without touching the Stellar SDK

```ts
import { ArgEncoder } from "@soroban-devkit/core";

const encoder = new ArgEncoder();
const args = encoder.encodeArgs(["GABC...", "1000000", true]);
// Infers: Address, i128 (large digit strings), and bool respectively
```

---

## API Reference

### `ContractSimulator`

| Method | Description |
|--------|-------------|
| `new ContractSimulator(network)` | Create a simulator for `mainnet`, `testnet`, `futurenet`, or `local` |
| `simulate(contractId, method, args, caller)` | Simulate a contract call and return a `SimulationResult` — on success, `returnValue` holds the invocation's decoded return value (same type mapping as `EventDecoder`), not just cost/footprint |
| `simulateSequence(calls, options?)` | Simulate several independent calls in order; stops at the first failure unless `{ stopOnFailure: false }` |

If a call would only succeed after archived contract data is restored, `success` is `false` but `needsRestore` is `true` and `restoreFee` holds the stroops fee for the required `RestoreFootprintOp` — distinguishing this from an ordinary failure with no recovery path:

```ts
const result = await sim.simulate(contractId, "get_price", args, caller);
if (result.needsRestore) {
  console.log(`Restore needed, fee: ${result.restoreFee} stroops`);
  // rawResult.restorePreamble.transactionData has what you need to build
  // and submit the RestoreFootprintOp yourself — this library simulates,
  // it doesn't submit transactions.
}
```

### `EventDecoder`

| Method | Description |
|--------|-------------|
| `decode(event)` | Decode a single `ContractEvent` — populates `decodedTopics` and `decodedData` |
| `decodeMany(events)` | Decode an array of events |

### `ContractMonitor`

| Method | Description |
|--------|-------------|
| `watch(options)` | Configure contract IDs, event filter, polling interval |
| `on('event', cb)` | Register a callback for incoming events |
| `on('error', cb)` | Register an error handler |
| `start()` | Begin polling |
| `stop()` | Stop polling |

If `pollingIntervalMs` is omitted, the interval isn't a fixed guess — each poll cycle calibrates against real ledger close cadence (via `getLatestLedger()`), clamped to 2–30 seconds. Passing `pollingIntervalMs` explicitly always wins and skips calibration entirely.

### `BindingGenerator`

| Method | Description |
|--------|-------------|
| `new BindingGenerator(options)` | Configure contract ID, output directory, network |
| `generate()` | Fetch the contract spec and write TypeScript bindings to disk |

Generated calls automatically use `ArgEncoder`'s `$u32`/`$u64`/`$u128`/`$u256` hints for arguments the contract spec declares as unsigned — you don't need to wrap them yourself the way you would calling `ArgEncoder` directly.

### `ArgEncoder`

| Method | Description |
|--------|-------------|
| `encode(value)` | Encode a single plain value into an `xdr.ScVal`, inferring its type |
| `encodeArgs(values)` | Encode an array of plain values, in order |

Plain integers/digit strings always infer the signed variant (`scvI32`/`scvI128`) — there's no contract spec to tell `ArgEncoder` a parameter is actually `u32`/`u64`/`u128`/`u256`, which is common for ids/counts/thresholds. Calling such a function fails with a cryptic host VM trap, not a clear error. Force the unsigned variant explicitly with a single-key hint object instead:

```ts
encoder.encodeArgs([{ $u32: 0 }]); // scvU32, not scvI32
encoder.encodeArgs([{ $u64: "18446744073709551615" }]); // scvU64, digit string for values beyond safe-integer range
encoder.encodeArgs([{ $u128: "1000000000000000000000" }]); // scvU128
encoder.encodeArgs([{ $u256: "115792089237316195423570985008687907853269984665640564039457584007913129639935" }]); // scvU256
```

---

## Supported Networks

| Network | RPC Endpoint |
|---------|-------------|
| `mainnet` | `https://mainnet.sorobanrpc.com` |
| `testnet` | `https://soroban-testnet.stellar.org` |
| `futurenet` | `https://rpc-futurenet.stellar.org` |
| `local` | `http://localhost:8000/soroban/rpc` |

Pass a `NetworkConfig` object instead of a network name to use a custom RPC endpoint (e.g. a paid provider), optionally with auth headers:

```ts
const simulator = new ContractSimulator({
  network: "mainnet",
  rpcUrl: "https://my-provider.example/rpc",
  networkPassphrase: "Public Global Stellar Network ; September 2015",
  headers: { "X-Api-Key": process.env.RPC_API_KEY! },
});
```

`ContractMonitor` accepts the same shape.

---

## Project Structure

```
soroban-devkit-core/
├── src/
│   ├── index.ts          # Public exports
│   ├── types.ts          # Shared types and network configs
│   ├── simulator.ts      # ContractSimulator
│   ├── decoder.ts        # EventDecoder
│   ├── decoded-value.ts  # Type-guard helpers for decoded values
│   ├── monitor.ts        # ContractMonitor
│   ├── bindings.ts       # BindingGenerator
│   ├── encoder.ts        # ArgEncoder
│   └── validation.ts     # Strkey validation helpers
├── tests/
│   ├── simulator.test.ts
│   ├── decoder.test.ts
│   ├── decoded-value.test.ts
│   ├── monitor.test.ts
│   ├── bindings.test.ts
│   ├── encoder.test.ts
│   ├── types.test.ts
│   └── validation.test.ts
├── package.json
├── tsconfig.json
└── README.md
```

---

## Contributing

This project is open source and welcomes contributions from the Stellar developer community.

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup instructions, coding standards, and how to pick up an issue.

**Good first issues** are tagged [`good first issue`](https://github.com/Raveu-lab/soroban-devkit-core/issues?q=label%3A%22good+first+issue%22) on GitHub.

---

## Roadmap

- [ ] Typed struct/union/enum bindings for `BindingGenerator` (currently maps to `any` — needs generating the UDT definitions themselves)
- [ ] Transaction replay from historical ledger

See [CHANGELOG.md](CHANGELOG.md) for what's actually shipped so far.

---

## License

MIT — see [LICENSE](LICENSE).

Built for the Stellar ecosystem.
