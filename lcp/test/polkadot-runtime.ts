// The runtime `polkadotRuntime` reads for a store file of vectors/polkadot-runtime-metadata.json, for building and
// decoding the profile's call by that runtime's metadata.
import { polkadotRuntime, type PolkadotNetwork, type PolkadotReader, type PolkadotRuntime } from "../src/polkadot.js";
import { runtimeMembers, type StoreName } from "./polkadot-metadata-store.js";
/**
 * The runtime `polkadotRuntime` reads for a store file on `network`, through a reader that answers only the runtime and
 * its metadata, for building the profile's call by that runtime's metadata.
 */
export async function runtimeFor(name: StoreName, network: PolkadotNetwork = "polkadot:68d56f15f85d3136970ec16946040bc1"): Promise<PolkadotRuntime> {
  const unused = async (): Promise<never> => {
    throw new Error("not read");
  };
  const reader: PolkadotReader = {
    network,
    extrinsic: unused,
    rawExtrinsics: unused,
    blockHash: unused,
    finalizedHeight: unused,
    headHeight: unused,
    accountNonce: unused,
    validate: unused,
    ...runtimeMembers(name),
  };
  const runtime = await polkadotRuntime(reader, 0n);
  if ("refused" in runtime) throw new Error(runtime.code);
  return runtime;
}
