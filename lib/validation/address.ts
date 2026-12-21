/**
 * Shared address validation helpers.
 *
 * Re-exports checksum-verified Stacks and Bitcoin helpers from focused modules.
 * Client components that only need Stacks validation should import directly from
 * `@/lib/validation/stacks-address` to avoid bundling `@scure/btc-signer`.
 */

export {
  isContractName,
  isStacksAddress,
  isStxAddress,
  isTestnetStxAddress,
  isStacksPrincipal,
  isContractPrincipal,
} from "./stacks-address";

export {
  isBtcMainnetAddress,
  isNativeSegwitBtcAddress,
  isTaprootBtcAddress,
} from "./btc-address";
