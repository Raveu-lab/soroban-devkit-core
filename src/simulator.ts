import {
  Contract,
  rpc,
  Transaction,
  TransactionBuilder,
  Account,
  BASE_FEE,
  xdr,
} from "@stellar/stellar-sdk";
import {
  NetworkConfig,
  SimulationResult,
  SimulationCall,
  Network,
  resolveNetworkConfig,
} from "./types";
import { EventDecoder } from "./decoder";

/**
 * ContractSimulator
 *
 * Simulates Soroban contract function calls without broadcasting to the network.
 * Single Responsibility: build a transaction, simulate it, normalize the result.
 *
 * Common pitfalls:
 * - `simulate()` is async. Always `await` it, or you get a Promise, not a result.
 * - `simulate()` never throws. Check `result.success` / `result.error` instead of
 *   wrapping the call in try/catch.
 * - `args` must be `xdr.ScVal[]`, not plain JS values. Encode them with
 *   `ArgEncoder.encodeArgs()`.
 * - The constructor takes a `Network` name or a full `NetworkConfig`. An unknown
 *   name such as `"testnett"` throws immediately.
 *
 * @example
 * ```ts
 * const sim = new ContractSimulator("testnet");
 * const result = await sim.simulate("CXXXXX", "transfer", [from, to, amount], "GXXXXX");
 * console.log(result.cost.minResourceFee);
 * ```
 */
export class ContractSimulator {
  /**
   * How long to wait before the single rate-limit retry, in ms. Short on
   * purpose: this is a "the RPC is briefly throttling us" retry, not the
   * general retry-with-backoff feature proposed for elsewhere.
   */
  private static readonly RATE_LIMIT_RETRY_DELAY_MS = 500;

  private readonly server: rpc.Server;
  private readonly config: NetworkConfig;
  private readonly decoder = new EventDecoder();

  constructor(networkOrConfig: Network | NetworkConfig) {
    this.config = resolveNetworkConfig(networkOrConfig);

    this.server = new rpc.Server(this.config.rpcUrl, {
      allowHttp: this.config.network === "local",
      headers: this.config.headers,
    });
  }

  /**
   * Simulate a contract invocation and return a normalized SimulationResult.
   * Never throws — all errors are caught and returned as { success: false, error }.
   *
   * @param contractId - The contract address in C... format
   * @param method     - The contract function name to call
   * @param args       - Array of XDR ScVal arguments
   * @param caller     - The caller's Stellar public key in G... format
   */
  async simulate(
    contractId: string,
    method: string,
    args: xdr.ScVal[],
    caller: string
  ): Promise<SimulationResult> {
    try {
      const sequenceNumber = await this.fetchSequenceNumber(caller);
      const tx = this.buildTransaction(contractId, method, args, caller, sequenceNumber);
      const response = await this.simulateTransactionWithRateLimitRetry(tx);
      return this.normalizeResponse(response);
    } catch (error) {
      return this.normalizeSimulationError(this.extractErrorMessage(error));
    }
  }

  /**
   * Extract a human-readable message from a caught value of unknown shape.
   * Public so it can be tested in isolation. `error instanceof Error ?
   * error.message : String(error)` degrades to the literal string
   * "[object Object]" for anything thrown that isn't a real Error
   * instance — confirmed live: @stellar/stellar-sdk/contract's
   * Client.from() throws a plain { code, message } object (not an Error)
   * for a non-existent contract.
   */
  extractErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    if (typeof error === "object" && error !== null && "message" in error) {
      const message = (error as { message: unknown }).message;
      if (typeof message === "string") {
        return message;
      }
    }
    return String(error);
  }

  /**
   * Detect whether a caught failure from the RPC is specifically an HTTP
   * 429 / rate-limit response, as distinct from a genuine simulation error.
   * Public so it can be tested in isolation.
   *
   * Recognizes both shapes the SDK can surface: an axios-style error with
   * `response.status === 429`, and any thrown value whose message mentions
   * the status code or rate limiting (axios's own message is only
   * "Request failed with status code 429").
   */
  isRateLimitError(error: unknown): boolean {
    const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
    if (status === 429) return true;
    const message = this.extractErrorMessage(error);
    return /\b429\b/.test(message) || /rate[ -]?limit|too many requests/i.test(message);
  }

  /**
   * Run simulateTransaction(), retrying exactly once — after a short
   * delay — when the RPC answers with a 429. A public RPC under load can
   * throttle transiently, and today that surfaces as a generic failure
   * identical to a real simulation error. Any other error is rethrown
   * untouched: this path must never retry a genuine simulation failure.
   */
  private async simulateTransactionWithRateLimitRetry(
    tx: Transaction
  ): Promise<rpc.Api.SimulateTransactionResponse> {
    try {
      return await this.server.simulateTransaction(tx);
    } catch (error) {
      if (!this.isRateLimitError(error)) throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, ContractSimulator.RATE_LIMIT_RETRY_DELAY_MS)
      );
      return await this.server.simulateTransaction(tx);
    }
  }

  /**
   * Estimate the minimum resource fee (stroops) for a contract call.
   * Wraps simulate(); throws with the simulation's error if it failed, since
   * a fee for a call that would not succeed is not meaningful.
   */
  async estimateFee(
    contractId: string,
    method: string,
    args: xdr.ScVal[],
    caller: string
  ): Promise<string> {
    const result = await this.simulate(contractId, method, args, caller);
    if (!result.success) {
      throw new Error(`estimateFee: simulation failed: ${result.error}`);
    }
    return result.cost.minResourceFee;
  }

  /**
   * Simulate a sequence of independent contract calls, in order.
   *
   * Each call is simulated against the current ledger state exactly like a
   * standalone `simulate()` — this does NOT chain state between steps (a
   * simulation never commits anything on-chain for a later step to see).
   * It's for checking that a planned multi-step flow would work — and what
   * it would cost — before submitting any of it for real.
   *
   * By default, stops at the first failing call (the returned array is
   * shorter than `calls` in that case). Pass `{ stopOnFailure: false }` to
   * run every call regardless.
   */
  async simulateSequence(
    calls: SimulationCall[],
    options: { stopOnFailure?: boolean } = {}
  ): Promise<SimulationResult[]> {
    const stopOnFailure = options.stopOnFailure ?? true;
    const results: SimulationResult[] = [];

    for (const call of calls) {
      const result = await this.simulate(call.contractId, call.method, call.args, call.caller);
      results.push(result);
      if (!result.success && stopOnFailure) {
        break;
      }
    }

    return results;
  }

  /**
   * Build a Soroban transaction for the given contract call.
   * Public so it can be unit-tested in isolation without a network call.
   *
   * @param contractId      - The contract address in C... format
   * @param method          - The function name to invoke
   * @param args            - XDR ScVal arguments
   * @param callerPublicKey - The caller's public key in G... format
   * @param sequenceNumber  - Current sequence number for the caller account
   */
  buildTransaction(
    contractId: string,
    method: string,
    args: xdr.ScVal[],
    callerPublicKey: string,
    sequenceNumber: string
  ): Transaction {
    const account = new Account(callerPublicKey, sequenceNumber);
    const contract = new Contract(contractId);

    return new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.config.networkPassphrase,
    })
      .addOperation(contract.call(method, ...args))
      .setTimeout(this.config.timeoutSeconds ?? 30)
      .build();
  }

  /**
   * Convert a simulation error message into a failed SimulationResult.
   * Public so it can be tested in isolation.
   *
   * @param errorMessage - The message to surface on the result
   * @param latestLedger - The ledger the RPC simulated against; omitted when
   *   the failure happened before any simulation response was received
   */
  normalizeSimulationError(errorMessage: string, latestLedger?: number): SimulationResult {
    return {
      success: false,
      error: errorMessage,
      latestLedger,
      footprint: { diskReadBytes: 0, writeBytes: 0, instructions: 0 },
      cost: { minResourceFee: "0" },
    };
  }

  /**
   * Normalize a restore-required simulation response. Public so it can be
   * tested in isolation without a network call.
   *
   * The call still counts as unsuccessful (`success: false`) — it didn't
   * actually run — but `needsRestore`/`restoreFee` distinguish this from
   * an ordinary failure with no recovery path, and `rawResult` keeps
   * `restorePreamble.transactionData` reachable for a caller who wants to
   * build and submit the RestoreFootprintOp themselves (out of scope for
   * this simulate-only library).
   */
  normalizeRestoreResponse(
    response: rpc.Api.SimulateTransactionRestoreResponse
  ): SimulationResult {
    return {
      success: false,
      error: "Contract data needs restoration before this call can succeed.",
      needsRestore: true,
      restoreFee: response.restorePreamble.minResourceFee,
      latestLedger: response.latestLedger,
      footprint: { diskReadBytes: 0, writeBytes: 0, instructions: 0 },
      cost: { minResourceFee: "0" },
      rawResult: response,
    };
  }

  /**
   * Fetch the current sequence number for a Stellar account.
   */
  private async fetchSequenceNumber(publicKey: string): Promise<string> {
    if (publicKey.length === 69 && publicKey[0] === "M") {
      throw new Error(
        "ContractSimulator: a muxed (M...) address can't be used as the transaction source account — pass the underlying G... account as the caller instead."
      );
    }
    try {
      const account = await this.server.getAccount(publicKey);
      return account.sequenceNumber();
    } catch (error) {
      throw await this.disambiguateAccountNotFound(error, publicKey);
    }
  }

  /**
   * `server.getAccount()` catches every failure underneath it — a real
   * missing account, a DNS failure, a connection refused, a timeout — and
   * rethrows all of them as the identical "Account not found: <key>"
   * message, discarding which one actually happened. Confirmed directly
   * against the SDK: a totally unreachable RPC host produces word-for-word
   * the same error as a real 404, so a typo'd --rpc-url gets reported as
   * "your account doesn't exist" instead of "the endpoint is unreachable".
   *
   * Only triggers on that exact message, so it adds one extra round trip
   * solely to the failure path this ambiguity affects — never to a
   * successful call, and never to an unrelated error shape.
   */
  private async disambiguateAccountNotFound(error: unknown, publicKey: string): Promise<Error> {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.startsWith("Account not found")) {
      return error instanceof Error ? error : new Error(message);
    }
    try {
      // getHealth(), not getLatestLedger(): getLatestLedger() parses a
      // headerXdr blob through @stellar/js-xdr, which throws its own
      // "unknown StellarValueType member for value 3" against real current
      // testnet (confirmed live) — that would make a healthy, reachable RPC
      // look unreachable here. getHealth() needs no XDR parsing.
      await this.server.getHealth();
      return new Error(message); // RPC is reachable — the account genuinely doesn't exist.
    } catch {
      return new Error(
        `ContractSimulator: the RPC endpoint (${this.config.rpcUrl}) could not be reached, so it's unclear whether "${publicKey}" exists. Check --rpc-url / the configured network.`
      );
    }
  }

  /**
   * Normalize a raw RPC simulation response into a SimulationResult.
   */
  private normalizeResponse(
    response: rpc.Api.SimulateTransactionResponse
  ): SimulationResult {
    if (rpc.Api.isSimulationError(response)) {
      return this.normalizeSimulationError(response.error, response.latestLedger);
    }

    if (rpc.Api.isSimulationRestore(response)) {
      return this.normalizeRestoreResponse(response);
    }

    return this.normalizeSuccessResponse(
      response as rpc.Api.SimulateTransactionSuccessResponse
    );
  }

  /**
   * Normalize a successful simulation response.
   * Public so it can be tested in isolation without a network call.
   */
  normalizeSuccessResponse(
    response: rpc.Api.SimulateTransactionSuccessResponse
  ): SimulationResult {
    const resources = response.transactionData?.build().resources();
    return {
      success: true,
      returnValue: response.result ? this.decoder.scValToJs(response.result.retval) : undefined,
      footprint: {
        diskReadBytes: Number(resources?.diskReadBytes() ?? 0),
        writeBytes: Number(resources?.writeBytes() ?? 0),
        instructions: Number(resources?.instructions() ?? 0),
      },
      cost: {
        minResourceFee: response.minResourceFee?.toString() ?? "0",
      },
      latestLedger: response.latestLedger,
      rawResult: response,
    };
  }
}
