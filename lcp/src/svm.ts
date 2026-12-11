/**
 * Solana rail pieces: the wire transaction and its one Memo instruction carrying the ATR hash in LCP string form, the
 * settlement read, and the payment-channels program's pieces.
 *
 * It also holds the digest of the message the payer signed. The settlement is read through a bounded reader. The
 * payment-channels pieces are its instructions and PDAs, the voucher, the session proof, and the channel's status read.
 *
 * @module
 */
export {
  ATA_PROGRAM,
  COMPUTE_BUDGET,
  MEMO_V3,
  MEMO_V4,
  PAYMENT_CHANNELS,
  RENT_SYSVAR,
  SYSTEM,
  TOKEN,
  TOKEN_2022,
  buildChannelMessage,
  buildSvmMessage,
  channelInstruction,
  channelPda,
  channelVoucherMessage,
  decodeSvmTx,
  findPda,
  isKey,
  openInstructionData,
  svmCarrier,
  svmDigest,
} from "./internal/svm.js";
export type {
  ChannelBuildInput,
  ChannelIx,
  SolanaNetwork,
  SvmBuildInput,
  SvmInstruction,
  SvmNonce,
  SvmTx,
  SvmV1Header,
} from "./internal/svm.js";
export {
  SVM_MAX_CANDIDATES,
  SVM_WALK_CALLS,
  svmChannelStatus,
  svmOpeningStatus,
  svmRecover,
  svmStatus,
} from "./internal/svm-read.js";
export type {
  ChannelStatus,
  SvmBlock,
  SvmCommitment,
  SvmCursor,
  SvmInner,
  SvmLanded,
  SvmMark,
  SvmQuery,
  SvmReader,
  SvmRef,
  SvmSignature,
  SvmStatus,
  SvmTokenBalance,
} from "./internal/svm-read.js";
export type { AgreedAt } from "./internal/agreed.js";
export type { AtIssue } from "./internal/position.js";
export {
  OPEN_DISCRIMINATOR,
  SEAL_DISCRIMINATOR,
  SETTLE_AND_SEAL_DISCRIMINATOR,
  openOf,
  sessionProof,
  solanaVoucher,
} from "./internal/svm-session.js";
export type { SvmCloseRef, SvmCloseStatus } from "./internal/svm-session.js";
