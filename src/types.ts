/**
 * Shared types and network configuration for soroban-devkit-core.
 * Type definitions, constants and the lookup from a network name to its config.
 */

import { xdr } from "@stellar/stellar-sdk";

/** Supported Stellar network identifiers */
export type Network = "mainnet" | "testnet" | "futurenet" | "local";

/** RPC connection configuration for a Stellar network */
export interface NetworkConfig {
  /** Network identifier */
  network: Network;
  /** Soroban RPC endpoint URL */
  rpcUrl: string;
  /**
   * Stellar network passphrase used when signing transactions.
   *
   * Must match the network's passphrase exactly, including casing, spacing
   * and punctuation. The network ID is the SHA-256 hash of this string, and
   * that ID is part of what gets signed, so a trailing space or one
   * wrong-case letter produces a different network context and signatures
   * the intended network rejects.
   *
   * Nothing here trims or validates the value, and simulating doesn't catch a
   * mismatch: the passphrase isn't part of the transaction envelope sent to
   * the RPC. Prefer copying from `NETWORK_CONFIGS` over retyping it.
   */
  networkPassphrase: string;
  /** Extra HTTP headers sent with every RPC request — e.g. an API key for a paid provider */
  headers?: Record<string, string>;
  /** Seconds a built transaction stays valid. Defaults to 30 when omitted — raise it for slow or heavily-loaded RPC endpoints. */
  timeoutSeconds?: number;
}

/** Pre-configured RPC settings for all supported networks */
export const NETWORK_CONFIGS: Record<Network, NetworkConfig> = Object.freeze({
  mainnet: Object.freeze({
    network: "mainnet",
    rpcUrl: "https://mainnet.sorobanrpc.com",
    networkPassphrase: "Public Global Stellar Network ; September 2015",
  }),
  testnet: Object.freeze({
    network: "testnet",
    rpcUrl: "https://soroban-testnet.stellar.org",
    networkPassphrase: "Test SDF Network ; September 2015",
  }),
  futurenet: Object.freeze({
    network: "futurenet",
    rpcUrl: "https://rpc-futurenet.stellar.org",
    networkPassphrase: "Test SDF Future Network ; October 2022",
  }),
  local: Object.freeze({
    network: "local",
    rpcUrl: "http://localhost:8000/soroban/rpc",
    networkPassphrase: "Standalone Network ; February 2017",
  }),
});

/**
 * Returns true if `value` is one of the four known network names.
 *
 * Useful as a type guard before passing an arbitrary string to APIs that
 * expect a `Network` — avoids duplicating ad-hoc checks against
 * `NETWORK_CONFIGS` keys at every call site.
 *
 * @example
 * ```ts
 * if (isNetwork(input)) {
 *   const config = NETWORK_CONFIGS[input]; // typed as NetworkConfig
 * }
 * ```
 */
export function isNetwork(value: unknown): value is Network {
  return (
    value === "mainnet" || value === "testnet" || value === "futurenet" || value === "local"
  );
}

/**
 * Resolve a network name to its pre-configured settings, or return a custom
 * config unchanged. Throws for an unknown name, which plain JavaScript callers
 * and unchecked input can pass despite the `Network` type.
 */
export function resolveNetworkConfig(networkOrConfig: Network | NetworkConfig): NetworkConfig {
  if (typeof networkOrConfig !== "string") return networkOrConfig;
  if (!Object.prototype.hasOwnProperty.call(NETWORK_CONFIGS, networkOrConfig)) {
    throw new Error(
      `Unknown network "${networkOrConfig}". Expected one of: ${Object.keys(NETWORK_CONFIGS).join(", ")}.`
    );
  }
  return NETWORK_CONFIGS[networkOrConfig];
}

/** A normalized Soroban contract event */
export interface ContractEvent {
  /** Ledger sequence where the event was emitted */
  ledger: number;
  /** ISO 8601 timestamp of ledger close */
  ledgerClosedAt: string;
  /** Contract address that emitted the event (C... format) */
  contractId: string;
  /** Paginated cursor ID for this event */
  id: string;
  /** Event classification */
  type: "contract" | "system" | "diagnostic";
  /** Raw topics as base64-encoded XDR strings */
  topics: string[];
  /** Raw data as a base64-encoded XDR string */
  data: string;
  /** Human-readable decoded topics — populated by EventDecoder */
  decodedTopics?: unknown[];
  /** Human-readable decoded data — populated by EventDecoder */
  decodedData?: unknown;
}

/** Result returned by ContractSimulator.simulate() */
export interface SimulationResult {
  /** Whether the simulation succeeded */
  success: boolean;
  /** Decoded return value from the simulated call, if any */
  returnValue?: unknown;
  /** Estimated resource usage */
  footprint: {
    diskReadBytes: number;
    writeBytes: number;
    instructions: number;
  };
  /** Estimated cost. cpuInstructions/memoryBytes were removed from the RPC
   * response upstream — minResourceFee (stroops) is what the protocol
   * actually reports now. */
  cost: {
    minResourceFee: string;
  };
  /** Error message when success is false */
  error?: string;
  /**
   * True when the simulation determined the call would succeed if archived
   * contract data is restored first — distinguishes this from an ordinary
   * failure, which has no such recovery path.
   */
  needsRestore?: boolean;
  /**
   * The minResourceFee (stroops) required for the RestoreFootprintOp that
   * would fix this, when `needsRestore` is true. The transaction data
   * needed to actually build that operation is on `rawResult` (as
   * `restorePreamble.transactionData`) — submitting it is outside this
   * library's simulate-only scope.
   */
  restoreFee?: string;
  /**
   * Sequence of the latest ledger known to the RPC node when it ran this
   * simulation — the ledger state the result reflects. Useful for debugging
   * stale-state issues. Undefined when no simulation response was received
   * (e.g. the account lookup or the RPC request itself failed).
   */
  latestLedger?: number;
  /** Raw RPC response for advanced use cases */
  rawResult?: unknown;
}

/** One call in a sequence passed to ContractSimulator.simulateSequence() */
export interface SimulationCall {
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  caller: string;
}

/** Options for BindingGenerator */
export interface BindingGeneratorOptions {
  /** Deployed contract ID in C... format */
  contractId: string;
  /** Output directory for generated TypeScript files */
  outputDir: string;
  /** Network the contract is deployed on — a name, or a full config for a custom RPC endpoint/auth headers */
  network: Network | NetworkConfig;
}
