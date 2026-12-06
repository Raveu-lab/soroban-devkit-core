import { rpc } from "@stellar/stellar-sdk";
import { NETWORK_CONFIGS, Network } from "../src/types";

describe("NETWORK_CONFIGS", () => {
  const networks: Network[] = ["mainnet", "testnet", "futurenet", "local"];

  it("contains an entry for every supported network", () => {
    for (const net of networks) {
      expect(NETWORK_CONFIGS[net]).toBeDefined();
    }
  });

  it("every config has a non-empty rpcUrl", () => {
    for (const net of networks) {
      expect(NETWORK_CONFIGS[net].rpcUrl.length).toBeGreaterThan(0);
    }
  });

  it("every config has a non-empty networkPassphrase", () => {
    for (const net of networks) {
      expect(NETWORK_CONFIGS[net].networkPassphrase.length).toBeGreaterThan(0);
    }
  });

  it("mainnet rpcUrl uses HTTPS", () => {
    expect(NETWORK_CONFIGS.mainnet.rpcUrl.startsWith("https://")).toBe(true);
  });

  it("testnet rpcUrl uses HTTPS", () => {
    expect(NETWORK_CONFIGS.testnet.rpcUrl.startsWith("https://")).toBe(true);
  });

  it("local rpcUrl uses HTTP", () => {
    expect(NETWORK_CONFIGS.local.rpcUrl.startsWith("http://")).toBe(true);
  });

  it("network field matches the key", () => {
    for (const net of networks) {
      expect(NETWORK_CONFIGS[net].network).toBe(net);
    }
  });

  it("mainnet's default rpcUrl is actually reachable without an API key", async () => {
    // The previous default (validationcloud.io's endpoint) returns
    // {"error":"invalid api key"} for every request with no credentials
    // configured — confirmed live. Unlike testnet/futurenet/local, mainnet
    // was silently unusable out of the box despite being documented
    // identically to the others in the README's Supported Networks table.
    // Verified against the real endpoint here, not just a health-check
    // assumption, matching this project's testnet integration tests.
    const server = new rpc.Server(NETWORK_CONFIGS.mainnet.rpcUrl);
    const health = await server.getHealth();
    expect(health.status).toBe("healthy");
  }, 15000);

  it("futurenet's default rpcUrl is actually reachable", async () => {
    // Unlike mainnet (above) and testnet (exercised constantly by
    // simulator.test.ts/monitor.test.ts), nothing ever actually calls
    // futurenet's RPC endpoint live — it's just as able to silently go
    // stale (a provider shutting it down, moving it, or requiring an API
    // key it never used to) with nothing here to catch it.
    const server = new rpc.Server(NETWORK_CONFIGS.futurenet.rpcUrl);
    const health = await server.getHealth();
    expect(health.status).toBe("healthy");
  }, 15000);
});
