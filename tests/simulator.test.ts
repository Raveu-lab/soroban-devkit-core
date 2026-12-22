import { rpc, xdr, Address, SorobanDataBuilder } from "@stellar/stellar-sdk";
import { ArgEncoder } from "../src/encoder";
import { ContractSimulator } from "../src/simulator";
import { NETWORK_CONFIGS, SimulationResult, SimulationCall } from "../src/types";

describe("ContractSimulator", () => {
  describe("constructor", () => {
    it("accepts a network name string", () => {
      expect(() => new ContractSimulator("testnet")).not.toThrow();
    });

    it("accepts a custom NetworkConfig object", () => {
      expect(
        () =>
          new ContractSimulator({
            network: "local",
            rpcUrl: "http://localhost:8000/soroban/rpc",
            networkPassphrase: "Standalone Network ; February 2017",
          })
      ).not.toThrow();
    });

    it("accepts a NetworkConfig with custom auth headers, for paid RPC providers", () => {
      expect(
        () =>
          new ContractSimulator({
            network: "mainnet",
            rpcUrl: "https://my-provider.example/rpc",
            networkPassphrase: "Public Global Stellar Network ; September 2015",
            headers: { "X-Api-Key": "secret" },
          })
      ).not.toThrow();
    });

    it("resolves all supported network names", () => {
      const networks = ["mainnet", "testnet", "futurenet", "local"] as const;
      for (const net of networks) {
        expect(() => new ContractSimulator(net)).not.toThrow();
      }
    });
  });

  describe("buildTransaction", () => {
    it("builds a transaction with the correct network passphrase", () => {
      const sim = new ContractSimulator("testnet");
      const tx = sim.buildTransaction(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "ping",
        [],
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        "0"
      );
      // Transaction should serialize without throwing
      expect(() => tx.toXDR()).not.toThrow();
    });

    it("includes the contract call operation", () => {
      const sim = new ContractSimulator("testnet");
      const tx = sim.buildTransaction(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "transfer",
        [],
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        "0"
      );
      expect(tx.operations).toHaveLength(1);
      expect(tx.operations[0].type).toBe("invokeHostFunction");
    });
  });

  describe("normalizeSimulationResult", () => {
    it("normalizes a simulation error response into a failed result", () => {
      const sim = new ContractSimulator("testnet");
      const result = sim.normalizeSimulationError("insufficient funds");
      expect(result.success).toBe(false);
      expect(result.error).toBe("insufficient funds");
      expect(result.footprint.instructions).toBe(0);
    });

    it("failed result always has zero cost fields", () => {
      const sim = new ContractSimulator("testnet");
      const result = sim.normalizeSimulationError("timeout");
      expect(result.cost.minResourceFee).toBe("0");
    });
  });

  describe("extractErrorMessage", () => {
    it("returns a real Error's message", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.extractErrorMessage(new Error("boom"))).toBe("boom");
    });

    it("returns .message from a thrown plain object that isn't an Error instance", () => {
      // @stellar/stellar-sdk/contract's Client.from() throws exactly this
      // shape for a non-existent contract — confirmed live: a plain
      // { code, message } object, not a real Error. simulate()'s catch
      // block previously did `error instanceof Error ? error.message :
      // String(error)`, which degrades this to "[object Object]".
      const sim = new ContractSimulator("testnet");
      const sdkStyleError = { code: 404, message: "Could not obtain contract hash from server" };
      expect(sim.extractErrorMessage(sdkStyleError)).toBe(
        "Could not obtain contract hash from server"
      );
    });

    it("falls back to String() for a plain string throw", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.extractErrorMessage("just a string")).toBe("just a string");
    });

    it("falls back to String() for an object with no message property", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.extractErrorMessage({ code: 500 })).toBe("[object Object]");
    });
  });

  describe("simulate", () => {
    it("returns a failed result for a fabricated all-same-char public key", async () => {
      // This key's own title used to say "the caller account does not exist
      // on testnet", but that's no longer true: against the real live
      // network, this exact all-A's key now resolves as a real account
      // (confirmed directly — getAccount succeeds), so the failure comes
      // from the contract's own missing storage value, not a missing
      // account. Kept as a regression guard on *some* failure surfacing
      // correctly, but it can no longer assert "Account not found" text —
      // see the dedicated unreachable-RPC test below for that path instead.
      const sim = new ContractSimulator("testnet");
      const result = await sim.simulate(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "ping",
        [],
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"
      );
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    }, 15000);

    it("fails clearly when simulating against a syntactically valid but nonexistent contract ID", async () => {
      // Verified against a real testnet call: this contract ID is a valid
      // C... strkey but has no deployed contract behind it, so simulate()
      // must return a clear failure that says the contract is missing —
      // not a confusing downstream error or "[object Object]".
      const sim = new ContractSimulator("testnet");
      const result = await sim.simulate(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "ping",
        [],
        "GC3BJ52UL6CBAJBSZRX5DIPHXUW6OGJFVWMQKV3GLBMXHEZ66BWLXZN6" // a real, existing account
      );
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
      expect(result.error).not.toBe("[object Object]");
      expect(result.error).toMatch(/missing|not found|nonexistent|does not exist|no such/i);
      expect(result.error).toMatch(/contract|storage|missing value/i);
    }, 15000);

    it("distinguishes an unreachable RPC endpoint from a genuinely missing account", async () => {
      // @stellar/stellar-sdk's Server.getAccount() catches every failure —
      // a real missing account, a DNS failure, a connection refused — and
      // rethrows all of them as the identical "Account not found: <key>"
      // message, discarding the actual cause. Confirmed directly against
      // the real SDK: a totally unreachable RPC host (DNS never resolves,
      // by RFC 2606's reserved .invalid TLD) produces word-for-word the
      // same message as a real 404. A user pointing --rpc-url at a typo'd
      // host gets told their own account doesn't exist.
      const sim = new ContractSimulator({
        network: "testnet",
        rpcUrl: "https://this-host-does-not-exist-12345.invalid",
        networkPassphrase: NETWORK_CONFIGS.testnet.networkPassphrase,
      });
      const result = await sim.simulate(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "ping",
        [],
        "GC3BJ52UL6CBAJBSZRX5DIPHXUW6OGJFVWMQKV3GLBMXHEZ66BWLXZN6" // a real, existing account
      );
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/rpc endpoint/i);
      expect(result.error).not.toMatch(/^Account not found/);
    }, 20000);

    it("gives a clear error for a muxed (M...) caller, not the raw strkey decode failure", async () => {
      // ArgEncoder now encodes M... addresses correctly as contract call
      // *arguments*, which makes it a natural thing for a user to also try
      // as --caller. Confirmed live: fetchSequenceNumber's getAccount()
      // call rejects an M-address with "invalid version byte. expected 48,
      // got 96" — a raw strkey-decoding detail that gives no indication
      // what's wrong or what to do about it.
      const sim = new ContractSimulator("testnet");
      const muxed = "MA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVAAAAAAAAAAAAAJLK";
      const result = await sim.simulate(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "ping",
        [],
        muxed
      );
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/muxed/i);
    }, 15000);
  });
});

describe("ContractSimulator — additional edge cases", () => {
  describe("buildTransaction", () => {
    it("uses BASE_FEE as the transaction fee", () => {
      const sim = new ContractSimulator("testnet");
      const tx = sim.buildTransaction(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "ping",
        [],
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        "0"
      );
      expect(Number(tx.fee)).toBeGreaterThan(0);
    });

    it("builds transaction with correct sequence number", () => {
      const sim = new ContractSimulator("testnet");
      const tx = sim.buildTransaction(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "ping",
        [],
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        "42"
      );
      // sequence number in transaction is incremented by 1
      expect(tx.sequence).toBe("43");
    });

    it("accepts xdr.ScVal args and includes them in the operation", () => {
      const sim = new ContractSimulator("testnet");
      const args = [xdr.ScVal.scvU32(100), xdr.ScVal.scvBool(true)];
      const tx = sim.buildTransaction(
        "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
        "my_method",
        args,
        "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        "0"
      );
      expect(tx.operations).toHaveLength(1);
    });
  });

  describe("normalizeSimulationError", () => {
    it("always sets success to false", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.normalizeSimulationError("any error").success).toBe(false);
    });

    it("preserves the exact error message", () => {
      const sim = new ContractSimulator("testnet");
      const msg = "Contract data needs restoration";
      expect(sim.normalizeSimulationError(msg).error).toBe(msg);
    });

    it("returns zero footprint values", () => {
      const sim = new ContractSimulator("testnet");
      const result = sim.normalizeSimulationError("err");
      expect(result.footprint).toEqual({ diskReadBytes: 0, writeBytes: 0, instructions: 0 });
    });
  });

  describe("normalizeSuccessResponse", () => {
    it("maps real diskReadBytes/writeBytes/instructions from the transaction data, and minResourceFee for cost", () => {
      const sim = new ContractSimulator("testnet");

      const transactionData = new SorobanDataBuilder().setResources(1000, 200, 300);

      const response = {
        id: "1",
        latestLedger: 100,
        events: [],
        _parsed: true,
        transactionData,
        minResourceFee: "999999",
      } as unknown as import("@stellar/stellar-sdk").rpc.Api.SimulateTransactionSuccessResponse;

      const result = sim.normalizeSuccessResponse(response);

      expect(result.success).toBe(true);
      expect(result.footprint).toEqual({
        diskReadBytes: 200,
        writeBytes: 300,
        instructions: 1000,
      });
      expect(result.cost).toEqual({ minResourceFee: "999999" });
    });

    it("decodes the real return value from response.result.retval, matching what EventDecoder would produce", () => {
      const sim = new ContractSimulator("testnet");

      const response = {
        id: "1",
        latestLedger: 100,
        events: [],
        _parsed: true,
        transactionData: new SorobanDataBuilder().setResources(1000, 200, 300),
        minResourceFee: "999999",
        cost: { cpuInsns: "42", memBytes: "84" },
        result: { auth: [], retval: xdr.ScVal.scvI32(42) },
      } as unknown as import("@stellar/stellar-sdk").rpc.Api.SimulateTransactionSuccessResponse;

      const result = sim.normalizeSuccessResponse(response);

      expect(result.returnValue).toBe(42);
    });

    it("leaves returnValue undefined when the simulation wasn't an invocation (no result field)", () => {
      const sim = new ContractSimulator("testnet");

      const response = {
        id: "1",
        latestLedger: 100,
        events: [],
        _parsed: true,
        transactionData: new SorobanDataBuilder().setResources(1000, 200, 300),
        minResourceFee: "999999",
        cost: { cpuInsns: "42", memBytes: "84" },
      } as unknown as import("@stellar/stellar-sdk").rpc.Api.SimulateTransactionSuccessResponse;

      const result = sim.normalizeSuccessResponse(response);

      expect(result.returnValue).toBeUndefined();
    });
  });

  describe("normalizeRestoreResponse", () => {
    // A "needs restoration" simulation previously became a dead-end error
    // string with no way to act on it — the actual restorePreamble
    // (minResourceFee + transactionData for a RestoreFootprintOp) was
    // silently discarded, even though the RPC response carries exactly
    // what's needed to build the restore operation. Forced callers to drop
    // down to the raw Stellar SDK themselves, defeating this library's
    // whole "no code required" purpose.
    function makeRestoreResponse() {
      return {
        id: "1",
        latestLedger: 100,
        events: [],
        _parsed: true,
        transactionData: new SorobanDataBuilder().setResources(1000, 200, 300),
        minResourceFee: "999999",
        result: { auth: [], retval: xdr.ScVal.scvVoid() },
        restorePreamble: {
          minResourceFee: "555555",
          transactionData: new SorobanDataBuilder(),
        },
      } as unknown as import("@stellar/stellar-sdk").rpc.Api.SimulateTransactionRestoreResponse;
    }

    it("marks the result as unsuccessful", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.normalizeRestoreResponse(makeRestoreResponse()).success).toBe(false);
    });

    it("sets needsRestore to true, so callers can distinguish this from an ordinary failure", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.normalizeRestoreResponse(makeRestoreResponse()).needsRestore).toBe(true);
    });

    it("surfaces restorePreamble.minResourceFee as restoreFee, instead of discarding it", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.normalizeRestoreResponse(makeRestoreResponse()).restoreFee).toBe("555555");
    });

    it("keeps the raw response available via rawResult, so an advanced caller can still reach restorePreamble.transactionData to build the restore operation themselves", () => {
      const sim = new ContractSimulator("testnet");
      const response = makeRestoreResponse();
      const result = sim.normalizeRestoreResponse(response);
      expect(result.rawResult).toBe(response);
    });

    it("includes a clear, actionable error message", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.normalizeRestoreResponse(makeRestoreResponse()).error).toMatch(/restor/i);
    });

    it("an ordinary failed simulation (normalizeSimulationError) leaves needsRestore undefined", () => {
      // Sanity check that the new field doesn't leak into the unrelated
      // failure path and get treated as "restorable" by mistake.
      const sim = new ContractSimulator("testnet");
      expect(sim.normalizeSimulationError("insufficient funds").needsRestore).toBeUndefined();
    });
  });

  describe("latestLedger", () => {
    it("surfaces the ledger sequence of a successful simulation", () => {
      const sim = new ContractSimulator("testnet");
      const response = {
        id: "1",
        latestLedger: 12345,
        events: [],
        _parsed: true,
        transactionData: new SorobanDataBuilder().setResources(1000, 200, 300),
        minResourceFee: "999999",
      } as unknown as import("@stellar/stellar-sdk").rpc.Api.SimulateTransactionSuccessResponse;

      expect(sim.normalizeSuccessResponse(response).latestLedger).toBe(12345);
    });

    it("surfaces the ledger sequence when a restore is required", () => {
      const sim = new ContractSimulator("testnet");
      const response = {
        id: "1",
        latestLedger: 12345,
        events: [],
        _parsed: true,
        transactionData: new SorobanDataBuilder(),
        minResourceFee: "999999",
        restorePreamble: {
          minResourceFee: "555555",
          transactionData: new SorobanDataBuilder(),
        },
      } as unknown as import("@stellar/stellar-sdk").rpc.Api.SimulateTransactionRestoreResponse;

      expect(sim.normalizeRestoreResponse(response).latestLedger).toBe(12345);
    });

    it("surfaces the ledger sequence when the simulation itself failed", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.normalizeSimulationError("host trap", 12345).latestLedger).toBe(12345);
    });

    it("is undefined when no simulation response was received", () => {
      const sim = new ContractSimulator("testnet");
      expect(sim.normalizeSimulationError("network down").latestLedger).toBeUndefined();
    });

    it("matches the raw RPC response of a real testnet simulation", async () => {
      // Same live token deployment and holder as examples/walkthrough.js.
      const token = "CCIHBZTH725SORDJYCH74HKP7GSSC52S6JT3BNH2JEQDLAKY5UXUSXST";
      const holder = "GC3BJ52UL6CBAJBSZRX5DIPHXUW6OGJFVWMQKV3GLBMXHEZ66BWLXZN6";
      const sim = new ContractSimulator("testnet");

      const result = await sim.simulate(
        token,
        "balance",
        new ArgEncoder().encodeArgs([holder]),
        holder
      );

      expect(result.error).toBeUndefined();
      expect(result.latestLedger).toBeGreaterThan(0);
      expect(result.latestLedger).toBe((result.rawResult as { latestLedger: number }).latestLedger);
    }, 15000);
  });

  describe("repeated simulations", () => {
    const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
    const CALLER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    const RUNS = 500;

    afterEach(() => jest.restoreAllMocks());

    function processListenerCounts(): Record<string, number> {
      return Object.fromEntries(
        process.eventNames().map((name) => [String(name), process.listenerCount(name)])
      );
    }

    it("does not accumulate listeners or per-instance state across many identical simulations", async () => {
      const getAccount = jest
        .spyOn(rpc.Server.prototype, "getAccount")
        .mockResolvedValue({ sequenceNumber: () => "1" } as never);
      const simulateTransaction = jest
        .spyOn(rpc.Server.prototype, "simulateTransaction")
        .mockResolvedValue({ latestLedger: 5, minResourceFee: "100" } as never);

      const sim = new ContractSimulator("testnet");
      const server = (sim as unknown as { server: object }).server;
      const serverKeysBefore = Object.keys(server).sort();
      const listenersBefore = processListenerCounts();

      for (let i = 0; i < RUNS; i++) {
        const result = await sim.simulate(CONTRACT, "ping", [], CALLER);
        expect(result.success).toBe(true);
      }

      // Every iteration really went through the client, so the checks below aren't vacuous.
      expect(getAccount).toHaveBeenCalledTimes(RUNS);
      expect(simulateTransaction).toHaveBeenCalledTimes(RUNS);

      // rpc.Server is not an EventEmitter, so there is no per-client listener
      // count to read; what could leak instead is a process-level handler or
      // a field added to the client on each call. Neither may change.
      expect(processListenerCounts()).toEqual(listenersBefore);
      expect(Object.keys(server).sort()).toEqual(serverKeysBefore);
    });

    it("does not accumulate listeners when every simulation fails", async () => {
      jest
        .spyOn(rpc.Server.prototype, "getAccount")
        .mockRejectedValue(new Error("RPC unreachable"));

      const sim = new ContractSimulator("testnet");
      const listenersBefore = processListenerCounts();

      for (let i = 0; i < RUNS; i++) {
        expect((await sim.simulate(CONTRACT, "ping", [], CALLER)).success).toBe(false);
      }

      expect(processListenerCounts()).toEqual(listenersBefore);
    });
  });

  describe("simulateSequence", () => {
    function makeResult(success: boolean, error?: string): SimulationResult {
      return {
        success,
        error,
        footprint: { diskReadBytes: 0, writeBytes: 0, instructions: 0 },
        cost: { minResourceFee: "0" },
      };
    }

    function makeCall(method: string): SimulationCall {
      return { contractId: "CABC", method, args: [], caller: "GABC" };
    }

    it("runs each call in order and returns all results when every call succeeds", async () => {
      const sim = new ContractSimulator("testnet");
      const spy = jest
        .spyOn(sim, "simulate")
        .mockResolvedValueOnce(makeResult(true))
        .mockResolvedValueOnce(makeResult(true))
        .mockResolvedValueOnce(makeResult(true));

      const results = await sim.simulateSequence([
        makeCall("first"),
        makeCall("second"),
        makeCall("third"),
      ]);

      expect(results).toHaveLength(3);
      expect(results.every((r) => r.success)).toBe(true);
      expect(spy).toHaveBeenCalledTimes(3);
      expect(spy.mock.calls[0][1]).toBe("first");
      expect(spy.mock.calls[1][1]).toBe("second");
      expect(spy.mock.calls[2][1]).toBe("third");
    });

    it("stops after the first failure by default, and does not call later steps", async () => {
      const sim = new ContractSimulator("testnet");
      const spy = jest
        .spyOn(sim, "simulate")
        .mockResolvedValueOnce(makeResult(true))
        .mockResolvedValueOnce(makeResult(false, "boom"))
        .mockResolvedValueOnce(makeResult(true));

      const results = await sim.simulateSequence([
        makeCall("first"),
        makeCall("second"),
        makeCall("third"),
      ]);

      expect(results).toHaveLength(2);
      expect(results[1].error).toBe("boom");
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("runs every call when stopOnFailure is false, even after a failure", async () => {
      const sim = new ContractSimulator("testnet");
      const spy = jest
        .spyOn(sim, "simulate")
        .mockResolvedValueOnce(makeResult(false, "boom"))
        .mockResolvedValueOnce(makeResult(true));

      const results = await sim.simulateSequence([makeCall("first"), makeCall("second")], {
        stopOnFailure: false,
      });

      expect(results).toHaveLength(2);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("returns an empty array for an empty call list", async () => {
      const sim = new ContractSimulator("testnet");
      expect(await sim.simulateSequence([])).toEqual([]);
    });
  });
});

describe("ContractSimulator — RPC rate-limit (429) retries (issue #59)", () => {
  const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
  const CALLER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

  afterEach(() => jest.restoreAllMocks());

  function mockHappyPath() {
    jest
      .spyOn(rpc.Server.prototype, "getAccount")
      .mockResolvedValue({ sequenceNumber: () => "1" } as never);
  }

  it("retries exactly once after a mocked 429 and succeeds on the second attempt", async () => {
    mockHappyPath();
    const simulateTransaction = jest
      .spyOn(rpc.Server.prototype, "simulateTransaction")
      .mockRejectedValueOnce(
        // axios-style failure: a 429 status rides on error.response.status,
        // not in the message.
        { response: { status: 429 }, message: "Request failed with status code 429" } as never
      )
      .mockResolvedValue({ latestLedger: 5, minResourceFee: "100" } as never);

    const result = await new ContractSimulator("testnet").simulate(
      CONTRACT,
      "ping",
      [],
      CALLER
    );

    expect(simulateTransaction).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
    expect(result.cost.minResourceFee).toBe("100");
  });

  it("also recognizes a rate limit that only surfaces in the thrown message", async () => {
    mockHappyPath();
    const simulateTransaction = jest
      .spyOn(rpc.Server.prototype, "simulateTransaction")
      .mockRejectedValueOnce(new Error("429 Too Many Requests") as never)
      .mockResolvedValue({ latestLedger: 5, minResourceFee: "100" } as never);

    const result = await new ContractSimulator("testnet").simulate(
      CONTRACT,
      "ping",
      [],
      CALLER
    );

    expect(simulateTransaction).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
  });

  it("never retries a genuine (non-429) simulation failure through this logic", async () => {
    mockHappyPath();
    const simulateTransaction = jest
      .spyOn(rpc.Server.prototype, "simulateTransaction")
      .mockRejectedValue(new Error("host trap: attempted to invoke a missing value") as never);

    const result = await new ContractSimulator("testnet").simulate(
      CONTRACT,
      "ping",
      [],
      CALLER
    );

    expect(simulateTransaction).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(result.error).toBe("host trap: attempted to invoke a missing value");
  });

  describe("isRateLimitError", () => {
    const sim = new ContractSimulator("testnet");

    it("matches an axios-style error carrying response.status 429", () => {
      expect(sim.isRateLimitError({ response: { status: 429 } })).toBe(true);
    });

    it("matches a message mentioning the 429 status code or rate limiting", () => {
      expect(sim.isRateLimitError(new Error("Request failed with status code 429"))).toBe(true);
      expect(sim.isRateLimitError(new Error("rate limit exceeded"))).toBe(true);
      expect(sim.isRateLimitError(new Error("Too Many Requests"))).toBe(true);
    });

    it("does not match unrelated failures", () => {
      expect(sim.isRateLimitError(new Error("host trap"))).toBe(false);
      expect(sim.isRateLimitError({ response: { status: 404 }, message: "not found" })).toBe(
        false
      );
    });
  });
});

describe("ContractSimulator — Vec arguments (issue #118)", () => {
  // multisig.initialize(signers: Vec<Address>, threshold: u32) from
  // soroban-devkit-contract, live on testnet (see that repo's ADDRESSES.md).
  // It's the only function across this project's deployed contracts that
  // takes a Vec argument.
  const MULTISIG = "CDZNH3VIJXIFINLQFUVU7NLUPSMRX7C6YHWRLOKWW2OC6BWBGOPOAFJE";
  const SIGNER_A = "GC3BJ52UL6CBAJBSZRX5DIPHXUW6OGJFVWMQKV3GLBMXHEZ66BWLXZN6"; // the deployer, a real account
  const SIGNER_B = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

  afterEach(() => jest.restoreAllMocks());

  it("sends a Vec<Address> argument to the RPC intact, element by element and in order", async () => {
    jest
      .spyOn(rpc.Server.prototype, "getAccount")
      .mockResolvedValue({ sequenceNumber: () => "1" } as never);
    const simulateTransaction = jest
      .spyOn(rpc.Server.prototype, "simulateTransaction")
      .mockResolvedValue({ latestLedger: 5, minResourceFee: "100" } as never);

    const args = new ArgEncoder().encodeArgs([[SIGNER_A, SIGNER_B], { $u32: 1 }]);
    const result = await new ContractSimulator("testnet").simulate(
      MULTISIG,
      "initialize",
      args,
      SIGNER_A
    );
    expect(result.success).toBe(true);

    expect(simulateTransaction).toHaveBeenCalledTimes(1);
    const tx = simulateTransaction.mock.calls[0][0] as import("@stellar/stellar-sdk").Transaction;
    const invocation = tx.operations[0] as unknown as { func: xdr.HostFunction };
    const sentArgs = invocation.func.invokeContract().args();

    expect(sentArgs).toHaveLength(2);
    expect(sentArgs[0].switch()).toBe(xdr.ScValType.scvVec());
    const sentSigners = sentArgs[0].vec() ?? [];
    expect(sentSigners.map((v) => Address.fromScVal(v).toString())).toEqual([SIGNER_A, SIGNER_B]);
    expect(sentArgs[1].switch()).toBe(xdr.ScValType.scvU32());
    expect(sentArgs[1].u32()).toBe(1);
  });

  it("decodes a Vec return value into a plain array", async () => {
    jest
      .spyOn(rpc.Server.prototype, "getAccount")
      .mockResolvedValue({ sequenceNumber: () => "1" } as never);
    jest.spyOn(rpc.Server.prototype, "simulateTransaction").mockResolvedValue({
      id: "1",
      latestLedger: 5,
      events: [],
      _parsed: true,
      transactionData: new SorobanDataBuilder(),
      minResourceFee: "100",
      result: {
        auth: [],
        retval: xdr.ScVal.scvVec([
          new Address(SIGNER_A).toScVal(),
          new Address(SIGNER_B).toScVal(),
        ]),
      },
    } as never);

    const result = await new ContractSimulator("testnet").simulate(
      MULTISIG,
      "initialize",
      new ArgEncoder().encodeArgs([[SIGNER_A, SIGNER_B], { $u32: 1 }]),
      SIGNER_A
    );

    expect(result.success).toBe(true);
    expect(result.returnValue).toEqual([SIGNER_A, SIGNER_B]);
  });

  it("gets a real Vec<Address> call through to the deployed contract's own logic on testnet", async () => {
    // The live multisig is already initialized, so the furthest a correct
    // call can get is the contract's own AlreadyInitialized check —
    // MultisigError::AlreadyInitialized = 1, surfaced as Error(Contract, #1).
    // Reaching it means the host accepted `signers` as a Vec and `threshold`
    // as a u32 and ran the function body. A call whose Vec argument didn't
    // arrive as a Vec never gets that far: verified live, a scalar in its
    // place fails earlier with Error(WasmVm, InvalidAction), and a dropped
    // argument with Error(WasmVm, UnexpectedSize).
    const sim = new ContractSimulator("testnet");
    const result = await sim.simulate(
      MULTISIG,
      "initialize",
      new ArgEncoder().encodeArgs([[SIGNER_A, SIGNER_B], { $u32: 1 }]),
      SIGNER_A
    );

    expect(result.error).toContain("Error(Contract, #1)");
    expect(result.success).toBe(false);
    expect(result.latestLedger).toBeGreaterThan(0);

    const notAVec = await sim.simulate(
      MULTISIG,
      "initialize",
      [xdr.ScVal.scvU32(5), xdr.ScVal.scvU32(1)],
      SIGNER_A
    );
    expect(notAVec.success).toBe(false);
    expect(notAVec.error).not.toContain("Error(Contract, #1)");
  }, 30000);
});

describe("ContractSimulator — real failure diagnostics (issue #51)", () => {
  // The live multisig contract deployed on testnet (same deployment the
  // Vec-argument tests above use); any genuinely invalid function name
  // against it produces a real, content-bearing RPC diagnostic.
  const MULTISIG = "CDZNH3VIJXIFINLQFUVU7NLUPSMRX7C6YHWRLOKWW2OC6BWBGOPOAFJE";
  const CALLER = "GC3BJ52UL6CBAJBSZRX5DIPHXUW6OGJFVWMQKV3GLBMXHEZ66BWLXZN6"; // the deployer, a real account

  it("preserves the RPC's real diagnostic string for an invalid function name, not just a failure flag", async () => {
    // Live RPC, deliberately not mocked: the acceptance criterion is that
    // the diagnostic text a failed simulation actually carries survives
    // normalizeSimulationError() verbatim. latestLedger proves a real
    // simulation response came back rather than an early network error.
    const result = await new ContractSimulator("testnet").simulate(
      MULTISIG,
      "definitely_not_a_real_function",
      [],
      CALLER
    );

    expect(result.success).toBe(false);
    expect(result.latestLedger).toBeGreaterThan(0);
    expect(typeof result.error).toBe("string");
    // The diagnostic itself: a failed invocation unwraps to a HostError
    // carrying a typed error code (e.g. "Error(WasmVm, ...)"), not a
    // generic or blank failure message.
    expect(result.error!.length).toBeGreaterThan(0);
    expect(result.error).toMatch(/HostError|Error\(/);
  }, 30000);
});

describe("ContractSimulator — configurable transaction timeout (issue #26)", () => {
  const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
  const CALLER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const BASE = { network: "local" as const, rpcUrl: "http://localhost:8000/soroban/rpc", networkPassphrase: "Standalone Network ; February 2017" };

  // setTimeout(n) sets maxTime = now + n (minTime stays 0), so measure from now.
  const windowSeconds = (sim: ContractSimulator) => {
    const tx = sim.buildTransaction(CONTRACT, "ping", [], CALLER, "0");
    return Number(tx.timeBounds!.maxTime) - Math.floor(Date.now() / 1000);
  };

  it("defaults to a 30 second timeout when timeoutSeconds is omitted", () => {
    expect(windowSeconds(new ContractSimulator(BASE))).toBeGreaterThanOrEqual(29);
    expect(windowSeconds(new ContractSimulator(BASE))).toBeLessThanOrEqual(30);
  });

  it("uses timeoutSeconds from the NetworkConfig when provided", () => {
    expect(windowSeconds(new ContractSimulator({ ...BASE, timeoutSeconds: 120 }))).toBeGreaterThanOrEqual(119);
    expect(windowSeconds(new ContractSimulator({ ...BASE, timeoutSeconds: 120 }))).toBeLessThanOrEqual(120);
  });
});

describe("ContractSimulator — estimateFee (issue #28)", () => {
  const CONTRACT = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
  const CALLER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

  it("returns only the minResourceFee from a successful simulation", async () => {
    const sim = new ContractSimulator("testnet");
    jest.spyOn(sim, "simulate").mockResolvedValue({
      success: true,
      footprint: { diskReadBytes: 1, writeBytes: 2, instructions: 3 },
      cost: { minResourceFee: "12345" },
    } as SimulationResult);
    await expect(sim.estimateFee(CONTRACT, "ping", [], CALLER)).resolves.toBe("12345");
  });

  it("forwards its arguments to simulate()", async () => {
    const sim = new ContractSimulator("testnet");
    const spy = jest.spyOn(sim, "simulate").mockResolvedValue({
      success: true,
      footprint: { diskReadBytes: 0, writeBytes: 0, instructions: 0 },
      cost: { minResourceFee: "1" },
    } as SimulationResult);
    const args = [xdr.ScVal.scvU32(7)];
    await sim.estimateFee(CONTRACT, "ping", args, CALLER);
    expect(spy).toHaveBeenCalledWith(CONTRACT, "ping", args, CALLER);
  });

  it("throws with the simulation's error when the simulation failed", async () => {
    const sim = new ContractSimulator("testnet");
    jest.spyOn(sim, "simulate").mockResolvedValue(
      sim.normalizeSimulationError("contract missing")
    );
    await expect(sim.estimateFee(CONTRACT, "ping", [], CALLER)).rejects.toThrow(
      "contract missing"
    );
  });
});
