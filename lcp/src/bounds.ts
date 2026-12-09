/**
 * The package's resource bounds: the largest input each of its decoders accepts, the deepest JSON it writes or reads,
 * and the largest ATR and longest slot name `assemble` accepts, with no pairing, rail or optional peer.
 *
 * None is a specification's limit; each bounds the work a decoder does on a value whose specification sets no size, and
 * is the same for every caller, so a server sizes its own request limits from them. The package root exports the same
 * bounds.
 *
 * @module
 */
export {
  MAX_ATR_BYTES,
  MAX_CHALLENGE_DEPTH,
  MAX_CHALLENGE_MEMBER_BYTES,
  MAX_CHALLENGES,
  MAX_CREDENTIAL_BYTES,
  MAX_HEADER_BYTES,
  MAX_JSON_DEPTH,
  MAX_LINK_LENGTH,
  MAX_OPTIONS,
  MAX_REQUEST_BYTES,
  MAX_SIGNATURE_BYTES,
  MAX_SLOT_NAME_LENGTH,
} from "./internal/bounds.js";
