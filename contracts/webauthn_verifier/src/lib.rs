//! Passkey signature verifier for OpenZeppelin smart accounts, as in
//! OpenZeppelin's examples. One deployment serves every payee account.
#![no_std]

use soroban_sdk::{contract, contractimpl, xdr::FromXdr, Bytes, BytesN, Env, Vec};
use stellar_accounts::verifiers::{
    webauthn::{self, WebAuthnSigData},
    Verifier,
};

#[cfg(test)]
mod test;

#[contract]
pub struct WebAuthnVerifier;

#[contractimpl]
impl Verifier for WebAuthnVerifier {
    /// An uncompressed P-256 public key.
    type KeyData = BytesN<65>;
    /// `WebAuthnSigData` as XDR.
    type SigData = Bytes;

    fn verify(e: &Env, signature_payload: Bytes, key_data: BytesN<65>, sig_data: Bytes) -> bool {
        let signed = WebAuthnSigData::from_xdr(e, &sig_data).expect("WebAuthnSigData as XDR");
        webauthn::verify(e, &signature_payload, &key_data, &signed)
    }

    fn canonicalize_key(_e: &Env, key_data: BytesN<65>) -> Bytes {
        key_data.into()
    }

    fn batch_canonicalize_key(e: &Env, keys_data: Vec<BytesN<65>>) -> Vec<Bytes> {
        Vec::from_iter(e, keys_data.iter().map(Bytes::from))
    }
}
