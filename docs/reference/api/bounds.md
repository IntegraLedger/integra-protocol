---
title: "@integraledger/lcp/bounds"
description: "The package's resource bounds: the largest input each of its decoders accepts, the deepest JSON it writes or reads, and the largest ATR and longest slot name `assemble` accepts, with no pairing, rail or optional peer."
---

# @integraledger/lcp/bounds

The package's resource bounds: the largest input each of its decoders accepts, the deepest JSON it writes or reads,
and the largest ATR and longest slot name `assemble` accepts, with no pairing, rail or optional peer.

None is a specification's limit; each bounds the work a decoder does on a value whose specification sets no size, and
is the same for every caller, so a server sizes its own request limits from them. The package root exports the same
bounds.

## References

### MAX\_ATR\_BYTES

Re-exports [MAX_ATR_BYTES](index.md#max_atr_bytes)

***

### MAX\_CHALLENGE\_DEPTH

Re-exports [MAX_CHALLENGE_DEPTH](index.md#max_challenge_depth)

***

### MAX\_CHALLENGE\_MEMBER\_BYTES

Re-exports [MAX_CHALLENGE_MEMBER_BYTES](index.md#max_challenge_member_bytes)

***

### MAX\_CHALLENGES

Re-exports [MAX_CHALLENGES](index.md#max_challenges)

***

### MAX\_CREDENTIAL\_BYTES

Re-exports [MAX_CREDENTIAL_BYTES](index.md#max_credential_bytes)

***

### MAX\_HEADER\_BYTES

Re-exports [MAX_HEADER_BYTES](index.md#max_header_bytes)

***

### MAX\_JSON\_DEPTH

Re-exports [MAX_JSON_DEPTH](index.md#max_json_depth)

***

### MAX\_LINK\_LENGTH

Re-exports [MAX_LINK_LENGTH](index.md#max_link_length)

***

### MAX\_OPTIONS

Re-exports [MAX_OPTIONS](index.md#max_options)

***

### MAX\_REQUEST\_BYTES

Re-exports [MAX_REQUEST_BYTES](index.md#max_request_bytes)

***

### MAX\_SIGNATURE\_BYTES

Re-exports [MAX_SIGNATURE_BYTES](index.md#max_signature_bytes)

***

### MAX\_SLOT\_NAME\_LENGTH

Re-exports [MAX_SLOT_NAME_LENGTH](index.md#max_slot_name_length)
