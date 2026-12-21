//! Feeds arbitrary bytes to the CCTP message parser. Anyone can submit a
//! message, so it must never crash, and it must read fields where they are.
//!
//! cargo +nightly fuzz run cctp_parse -- -max_total_time=60
#![no_main]

use corridor_router::cctp;
use libfuzzer_sys::fuzz_target;
use soroban_sdk::{address_payload::AddressPayload, Bytes, Env};

const HOOK: usize = 376;

fuzz_target!(|data: &[u8]| {
    let env = Env::default();
    // Random bytes almost never form a valid message, so try them as one too.
    let mut shaped = data.to_vec();
    shaped.resize(HOOK + 69, 0);
    shaped[HOOK..HOOK + 4].copy_from_slice(b"CRD1");
    for raw in [data, &shaped] {
        let Ok(m) = cctp::parse(&env, &Bytes::from_slice(&env, raw)) else {
            continue;
        };
        assert_eq!(raw.len(), HOOK + 69);
        assert_eq!(m.request_id.to_array(), raw[HOOK + 4..HOOK + 36]);
        let (kind, key) = match m.refund_to.to_payload().unwrap() {
            AddressPayload::AccountIdPublicKeyEd25519(key) => (0, key),
            AddressPayload::ContractIdHash(key) => (1, key),
        };
        assert_eq!(kind, raw[HOOK + 36]);
        assert_eq!(key.to_array(), raw[HOOK + 37..]);
    }
});
