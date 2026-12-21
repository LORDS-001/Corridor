extern crate std;

use p256::ecdsa::{signature::hazmat::PrehashSigner, Signature, SigningKey};
use soroban_sdk::{xdr::ToXdr, Bytes, BytesN, Env, Vec};
use stellar_accounts::verifiers::{utils::base64_url_encode, webauthn::WebAuthnSigData};

use crate::{WebAuthnVerifier, WebAuthnVerifierClient};

const PAYLOAD: [u8; 32] = [9; 32];
/// The person was there (1) and proved it with a fingerprint, face or PIN (4).
const VERIFIED: u8 = 0b101;

struct Setup {
    env: Env,
    verifier: WebAuthnVerifierClient<'static>,
    passkey: SigningKey,
}

fn setup() -> Setup {
    let env = Env::default();
    let verifier = WebAuthnVerifierClient::new(&env, &env.register(WebAuthnVerifier, ()));
    Setup {
        env,
        verifier,
        passkey: SigningKey::from_slice(&[7; 32]).unwrap(),
    }
}

impl Setup {
    fn key(&self, passkey: &SigningKey) -> BytesN<65> {
        let point = passkey.verifying_key().to_encoded_point(false);
        BytesN::from_array(&self.env, point.as_bytes().try_into().unwrap())
    }

    /// What a browser returns when `passkey` signs `payload`.
    fn sign(&self, payload: &[u8; 32], kind: &str, flags: u8) -> Bytes {
        let env = &self.env;
        let mut challenge = [0; 43];
        base64_url_encode(&mut challenge, payload);
        let challenge = core::str::from_utf8(&challenge).unwrap();
        let client_data = std::format!(
            r#"{{"type":"{kind}","challenge":"{challenge}","origin":"http://localhost","crossOrigin":false}}"#
        );
        let client_data = Bytes::from_slice(env, client_data.as_bytes());
        let mut authenticator_data = [0; 37];
        authenticator_data[32] = flags;
        let authenticator_data = Bytes::from_array(env, &authenticator_data);

        let mut message = authenticator_data.clone();
        message.extend_from_array(&env.crypto().sha256(&client_data).to_array());
        let digest = env.crypto().sha256(&message).to_array();
        let signature: Signature = self.passkey.sign_prehash(&digest).unwrap();
        let signature: [u8; 64] = signature
            .normalize_s()
            .unwrap_or(signature)
            .to_bytes()
            .into();
        let signature = BytesN::from_array(env, &signature);
        WebAuthnSigData {
            signature,
            authenticator_data,
            client_data,
        }
        .to_xdr(env)
    }

    fn verify(&self, payload: &[u8; 32], key: &SigningKey, signed: &Bytes) -> bool {
        self.verifier.verify(
            &Bytes::from_array(&self.env, payload),
            &self.key(key),
            signed,
        )
    }
}

#[test]
fn a_passkey_signature_is_accepted() {
    let s = setup();
    let signed = s.sign(&PAYLOAD, "webauthn.get", VERIFIED);
    assert!(s.verify(&PAYLOAD, &s.passkey, &signed));
}

#[test]
#[should_panic(expected = "Error(Contract, #3114)")]
fn a_signature_for_another_call_is_refused() {
    let s = setup();
    let signed = s.sign(&PAYLOAD, "webauthn.get", VERIFIED);
    s.verify(&[8; 32], &s.passkey, &signed);
}

#[test]
#[should_panic(expected = "Error(Crypto, InvalidInput)")]
fn another_passkey_is_refused() {
    let s = setup();
    let signed = s.sign(&PAYLOAD, "webauthn.get", VERIFIED);
    s.verify(
        &PAYLOAD,
        &SigningKey::from_slice(&[6; 32]).unwrap(),
        &signed,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #3117)")]
fn a_device_that_did_not_check_the_person_is_refused() {
    let s = setup();
    s.verify(&PAYLOAD, &s.passkey, &s.sign(&PAYLOAD, "webauthn.get", 1));
}

#[test]
#[should_panic(expected = "Error(Contract, #3113)")]
fn a_registration_is_not_a_signature() {
    let s = setup();
    s.verify(
        &PAYLOAD,
        &s.passkey,
        &s.sign(&PAYLOAD, "webauthn.create", VERIFIED),
    );
}

#[test]
fn keys_are_already_canonical() {
    let s = setup();
    let key = s.key(&s.passkey);
    let bytes = Bytes::from(key.clone());
    assert_eq!(s.verifier.canonicalize_key(&key), bytes);
    let keys = Vec::from_array(&s.env, [key]);
    assert_eq!(
        s.verifier.batch_canonicalize_key(&keys),
        Vec::from_array(&s.env, [bytes])
    );
}
