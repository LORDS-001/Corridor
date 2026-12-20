//! Parsing for inbound CCTP V2 burn messages that carry Corridor hook data.
//!
//! The source burn must name the router as both `mintRecipient` and
//! `destinationCaller`. Only the router can then redeem the message, so nobody
//! can mint the USDC without settling or refunding the request.
//!
//! Hook data (69 bytes): `"CRD1" | request_id (32) | kind (1) | refund key (32)`
//! where kind 0 is an account (G...) and kind 1 is a contract (C...).

use soroban_sdk::{address_payload::AddressPayload, Address, Bytes, BytesN, Env};

use crate::types::Error;

// CCTP V2 message header.
const SOURCE_DOMAIN: u32 = 4;
const NONCE: u32 = 12;
const BODY: u32 = 148;
// Burn message, which starts at the body.
const MINT_RECIPIENT: u32 = BODY + 36;
const HOOK: u32 = BODY + 228;
// Corridor hook data.
const HOOK_ID: u32 = HOOK + 4;
const HOOK_KIND: u32 = HOOK + 36;
const HOOK_KEY: u32 = HOOK + 37;
const MESSAGE_LEN: u32 = HOOK + 69;

const HOOK_TAG: [u8; 4] = *b"CRD1";

#[derive(Debug)]
pub struct Inbound {
    pub nonce: BytesN<32>,
    pub source_domain: u32,
    pub mint_recipient: BytesN<32>,
    pub request_id: BytesN<32>,
    pub refund_to: Address,
}

/// Reads the fields Corridor needs. Nothing here is trusted until Circle's
/// MessageTransmitter has verified the attestation in the same transaction.
pub fn parse(env: &Env, message: &Bytes) -> Result<Inbound, Error> {
    if message.len() != MESSAGE_LEN || read::<4>(message, HOOK)?.to_array() != HOOK_TAG {
        return Err(Error::InvalidMessage);
    }
    let key = read::<32>(message, HOOK_KEY)?;
    let payload = match message.get(HOOK_KIND) {
        Some(0) => AddressPayload::AccountIdPublicKeyEd25519(key),
        Some(1) => AddressPayload::ContractIdHash(key),
        _ => return Err(Error::InvalidMessage),
    };
    Ok(Inbound {
        nonce: read(message, NONCE)?,
        source_domain: u32::from_be_bytes(read::<4>(message, SOURCE_DOMAIN)?.to_array()),
        mint_recipient: read(message, MINT_RECIPIENT)?,
        request_id: read(message, HOOK_ID)?,
        refund_to: Address::from_payload(env, payload),
    })
}

/// True when `address` is the contract whose raw 32-byte ID is `id`.
pub fn is_contract(address: &Address, id: &BytesN<32>) -> bool {
    matches!(address.to_payload(), Some(AddressPayload::ContractIdHash(h)) if h == *id)
}

fn read<const N: usize>(message: &Bytes, at: u32) -> Result<BytesN<N>, Error> {
    message
        .slice(at..at + N as u32)
        .try_into()
        .map_err(|_| Error::InvalidMessage)
}
