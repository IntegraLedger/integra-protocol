---
title: "@integraledger/lcp/legal-context-return"
description: "The return after an agreement (legal-context-return.md): the `Legal-Context` header, by which a buyer's agent that has made the agreement repeats its request with the sale's H and, where the sale has one, its return value; and the member by which an agreement option names the sale's charge options it serves."
---

# @integraledger/lcp/legal-context-return

The return after an agreement (legal-context-return.md): the `Legal-Context` header, by which a buyer's agent that has
made the agreement repeats its request with the sale's H and, where the sale has one, its return value; and the
member by which an agreement option names the sale's charge options it serves.

It imports no pairing, no rail and no optional peer, so a bundle of it holds these and the core functions they call,
and nothing else. The package root exports the same names: each is one function or value, reached by either path.

## Interfaces

### LegalContextRecord

What a resource server's own record holds for the request a return names: the sale's H, and its return value where it has one.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-h"></a> `h` | `` `0x${string}` `` |
| <a id="property-returnvalue"></a> `returnValue?` | `Uint8Array`\<`ArrayBufferLike`\> |

***

### LegalContextReturn

What a `Legal-Context` header carries: H, and the sale's return value where it has one, as 32 bytes.

#### Properties

| Property | Type |
| ------ | ------ |
| <a id="property-h-1"></a> `h` | `` `0x${string}` `` |
| <a id="property-returnvalue-1"></a> `returnValue?` | `Uint8Array`\<`ArrayBufferLike`\> |

## Variables

### LEGAL\_CONTEXT\_HEADER

> `const` **LEGAL\_CONTEXT\_HEADER**: `"Legal-Context"` = `"Legal-Context"`

The header's name.

***

### LEGAL\_CONTEXT\_META

> `const` **LEGAL\_CONTEXT\_META**: `"com.integraledger.lcp/legal-context"` = `"com.integraledger.lcp/legal-context"`

The `_meta` key under which an MCP tool result, and each later tool call's `params`, carry the header's value.

***

### LEGAL\_CONTEXT\_SERVES

> `const` **LEGAL\_CONTEXT\_SERVES**: `"legalContextServes"` = `"legalContextServes"`

The member by which an agreement option names the charge options it serves: in an x402 option's `extra`, in an MPP challenge's `opaque`.

***

### RETURN\_VALUE\_BYTES

> `const` **RETURN\_VALUE\_BYTES**: `32` = `32`

The length of a sale's return value, in bytes.

## Functions

### checkLegalContextReturn()

> **checkLegalContextReturn**(`value`, `record`): `true` \| [`Refusal`](index.md#refusal)

The check a resource server makes of a return: `value`, a `Legal-Context` header's value or the same value from an
MCP `_meta`, read as `fromLegalContextHeader` reads it (`return/header-malformed`); its H the record's H
(`return/not-this-sale`); and its return value the record's, compared in constant time, an `rv` given where the
record holds none and none given where it holds one refused alike (`return/value-mismatch`). True where all hold. A
record whose H is not a 32-byte hash is `return/not-this-sale`, and one whose return value is not 32 bytes is
`return/value-mismatch`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `value` | `unknown` |
| `record` | [`LegalContextRecord`](#legalcontextrecord) |

#### Returns

`true` \| [`Refusal`](index.md#refusal)

***

### fromLegalContextHeader()

> **fromLegalContextHeader**(`value`): [`Refusal`](index.md#refusal) \| [`LegalContextReturn`](#legalcontextreturn)

H, and the return value where the header carries `rv`, from a `Legal-Context` header's value, parsed as an RFC 9651
Item (section 4.2): spaces before and after the item and after each `;`; a bare item that is a token, H's LCP string
in lowercase hex; and parameters whose keys are `rv` alone, a repeated key overwriting the value before it
(section 4.2.3.2). `rv` is a byte sequence of 32 bytes in the standard base64 alphabet, read with its `=` padding
absent and with bits set past its last byte, which section 4.2.7 says a parser should not refuse. Any other value is
`return/header-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `value` | `unknown` |

#### Returns

[`Refusal`](index.md#refusal) \| [`LegalContextReturn`](#legalcontextreturn)

***

### servesOf()

> **servesOf**(`option`, `atr?`): readonly `string`[] \| [`Refusal`](index.md#refusal) \| `undefined`

The charge options an agreement option names as those it serves: each `<slot>/<i>`, the option at index `i` of the
charge options the ATR binding slot of that name holds: `accepts` of `x402`, `challenges` of `mpp`, `paymentOptions`
of `ack`, and `options` of `acp`, `ap2`, `card` and `ucp`. On an x402 option the member is
`extra.legalContextServes`, an array of those strings; on an MPP challenge it is `opaque`'s `legalContextServes`,
those strings joined by one space. Undefined where the option carries no such member; `return/serves-malformed`
where the member is not 1 to 32 distinct such strings. Where `atr`, the ATR's bytes, is given, each name is also
resolved against it: a name whose slot is not the ATR's binding slot (its member after `atrVersion` and `id`), or
whose index is not below the number of charge options that slot holds, is `return/serves-malformed`, and so is every
name where `atr` is not the bytes of a UTF-8 JSON object of at most 1 MiB.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `option` | `unknown` |
| `atr?` | `Uint8Array`\<`ArrayBufferLike`\> |

#### Returns

readonly `string`[] \| [`Refusal`](index.md#refusal) \| `undefined`

***

### toLegalContextHeader()

> **toLegalContextHeader**(`h`, `returnValue?`): `string` \| [`Refusal`](index.md#refusal)

The header's value, an RFC 9651 Item: H's LCP string as a token, and, where `returnValue` is given, the parameter
`rv`, its 32 bytes as a byte sequence. An H that is not a 32-byte hash, or a return value that is not 32 bytes, is
`return/header-malformed`.

#### Parameters

| Parameter | Type |
| ------ | ------ |
| `h` | `` `0x${string}` `` |
| `returnValue?` | `Uint8Array`\<`ArrayBufferLike`\> |

#### Returns

`string` \| [`Refusal`](index.md#refusal)
