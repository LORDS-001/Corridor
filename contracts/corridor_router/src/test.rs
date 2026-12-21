extern crate std;

use proptest::prelude::*;
use soroban_sdk::{
    address_payload::AddressPayload,
    symbol_short,
    testutils::{Address as _, BytesN as _, EnvTestConfig, Events as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    Address, Bytes, BytesN, Env, Event as _,
};

use crate::*;

const ONE: i128 = 10_000_000;
const START: i128 = 10_000 * ONE;
const BASE_DOMAIN: u32 = 6;

// ---------- stand-ins for other contracts ----------

mod guard {
    use soroban_sdk::{contract, contractimpl, symbol_short, Address, Env, Error, Symbol};

    /// Fails with whatever code the test sets; 0 passes, u32::MAX crashes.
    #[contract]
    pub struct MockGuard;

    #[contractimpl]
    impl MockGuard {
        pub fn set(env: Env, peg: u32, rate: u32) {
            let s = env.storage().instance();
            s.set(&symbol_short!("peg"), &peg);
            s.set(&symbol_short!("rate"), &rate);
        }
        pub fn check_peg(env: Env, _asset: Address) {
            run(&env, symbol_short!("peg"));
        }
        pub fn check_rate(env: Env, _asset: Address, _in: i128, _out: i128, _bps: u32) {
            run(&env, symbol_short!("rate"));
        }
    }

    fn run(env: &Env, key: Symbol) {
        match env.storage().instance().get(&key).unwrap_or(0u32) {
            0 => {}
            u32::MAX => panic!("guard crashed"),
            code => env.panic_with_error(Error::from_contract_error(code)),
        }
    }
}

mod adapter {
    use soroban_sdk::{contract, contractimpl, symbol_short, token::TokenClient, Address, Env};

    /// Pays `bps`/10000 of the input and lies about the result.
    #[contract]
    pub struct MockAdapter;

    #[contractimpl]
    impl MockAdapter {
        pub fn set_bps(env: Env, bps: i128) {
            env.storage().instance().set(&symbol_short!("bps"), &bps);
        }
        pub fn swap_exact_in(
            env: Env,
            to: Address,
            _token_in: Address,
            token_out: Address,
            amount_in: i128,
        ) -> i128 {
            let bps: i128 = env
                .storage()
                .instance()
                .get(&symbol_short!("bps"))
                .unwrap_or(10_000);
            let out = amount_in * bps / 10_000;
            TokenClient::new(&env, &token_out).transfer(&env.current_contract_address(), &to, &out);
            i128::MAX
        }
    }
}

mod transmitter {
    use soroban_sdk::{contract, contractimpl, token::TokenClient, Address, Bytes, Env};

    /// Mints like Circle's: amount minus fee, 6 decimals scaled to 7.
    #[contract]
    pub struct MockTransmitter;

    #[contractimpl]
    impl MockTransmitter {
        pub fn __constructor(env: Env, usdc: Address) {
            env.storage().instance().set(&0u32, &usdc);
        }
        pub fn receive_message(env: Env, caller: Address, message: Bytes, att: Bytes) -> bool {
            caller.require_auth();
            assert!(!att.is_empty(), "bad attestation");
            let usdc: Address = env.storage().instance().get(&0u32).unwrap();
            let read = |at: u32| {
                let mut b = [0u8; 16];
                message.slice(at + 16..at + 32).copy_into_slice(&mut b);
                i128::from_be_bytes(b)
            };
            let net = (read(148 + 68) - read(148 + 164)) * 10;
            TokenClient::new(&env, &usdc).transfer(&env.current_contract_address(), &caller, &net);
            true
        }
    }
}

// ---------- setup ----------

struct Setup {
    env: Env,
    router: CorridorRouterClient<'static>,
    usdc: TokenClient<'static>,
    coin: TokenClient<'static>,
    guard: guard::MockGuardClient<'static>,
    adapter: adapter::MockAdapterClient<'static>,
    admin: Address,
    payee: Address,
    payer: Address,
}

fn new_env() -> Env {
    Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    })
}

fn setup() -> Setup {
    let env = new_env();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);

    let admin = Address::generate(&env);
    let payee = Address::generate(&env);
    let payer = Address::generate(&env);
    let asset = || {
        env.register_stellar_asset_contract_v2(admin.clone())
            .address()
    };
    let (usdc, coin) = (asset(), asset());
    let guard = env.register(guard::MockGuard, ());
    let adapter = env.register(adapter::MockAdapter, ());
    let transmitter = env.register(transmitter::MockTransmitter, (&usdc,));
    let router = env.register(CorridorRouter, (&admin, &usdc, &guard, &transmitter));

    for holder in [&payer, &adapter, &transmitter] {
        StellarAssetClient::new(&env, &usdc).mint(holder, &START);
    }
    StellarAssetClient::new(&env, &coin).mint(&payer, &START);
    let s = Setup {
        router: CorridorRouterClient::new(&env, &router),
        usdc: TokenClient::new(&env, &usdc),
        coin: TokenClient::new(&env, &coin),
        guard: guard::MockGuardClient::new(&env, &guard),
        adapter: adapter::MockAdapterClient::new(&env, &adapter),
        env,
        admin,
        payee,
        payer,
    };
    s.router.set_adapter(&s.coin.address, &s.adapter.address);
    s
}

impl Setup {
    fn input(&self, usdc_required: i128) -> RequestInput {
        RequestInput {
            fiat_code: symbol_short!("CAD"),
            fiat_amount: 500_000,
            fiat_floor: 495_000,
            usdc_required,
            anchor: Address::generate(&self.env),
            quote_hash: BytesN::from_array(&self.env, &[7; 32]),
            quote_expires: 2_000,
            request_expires: 5_000,
            max_slippage_bps: 50,
        }
    }
    fn request(&self, usdc_required: i128) -> BytesN<32> {
        self.router
            .create_request(&self.payee, &self.input(usdc_required))
    }
    fn pay(&self, id: &BytesN<32>, asset: &Address, amount: i128, min: i128) -> Option<Error> {
        err(self.router.try_pay(&self.payer, id, asset, &amount, &min))
    }
    fn pay_usdc(&self, id: &BytesN<32>, amount: i128) -> Option<Error> {
        self.pay(id, &self.usdc.address, amount, 0)
    }
    fn pay_coin(&self, id: &BytesN<32>, amount: i128, min: i128) -> Option<Error> {
        self.pay(id, &self.coin.address, amount, min)
    }
    fn status(&self, id: &BytesN<32>) -> Status {
        self.router.get_request(id).status
    }
    /// Nothing moved and the router holds nothing.
    fn assert_untouched(&self) {
        assert_eq!(self.usdc.balance(&self.payer), START);
        assert_eq!(self.coin.balance(&self.payer), START);
        assert_eq!(self.usdc.balance(&self.payee), 0);
        self.assert_router_empty();
    }
    fn assert_router_empty(&self) {
        assert_eq!(self.usdc.balance(&self.router.address), 0);
        assert_eq!(self.coin.balance(&self.router.address), 0);
    }
    fn message(&self, id: &BytesN<32>, amount6: i128, fee6: i128, nonce: u8) -> Bytes {
        let to = &self.router.address;
        message(&self.env, to, id, &self.payer, amount6, fee6, nonce)
    }
    fn att(&self) -> Bytes {
        Bytes::from_array(&self.env, &[1])
    }
    fn settle(&self, m: &Bytes) -> Option<Error> {
        err(self.router.try_settle_cctp(m, &self.att()))
    }
    fn refund(&self, m: &Bytes) -> Option<Error> {
        err(self.router.try_refund_cctp(m, &self.att()))
    }
}

/// The contract error a `try_` call failed with, or `None` on success.
fn err<T, C>(r: Result<Result<T, C>, Result<soroban_sdk::Error, InvokeError>>) -> Option<Error> {
    match r {
        Ok(Ok(_)) => None,
        Ok(Err(_)) => panic!("bad return value"),
        Err(Ok(e)) => Some(Error::try_from(e).expect("unknown error code")),
        Err(Err(e)) => panic!("not a contract error: {e:?}"),
    }
}

fn payload(a: &Address) -> (u8, BytesN<32>) {
    match a.to_payload().unwrap() {
        AddressPayload::AccountIdPublicKeyEd25519(k) => (0, k),
        AddressPayload::ContractIdHash(k) => (1, k),
    }
}

/// A CCTP V2 burn message laid out the way Circle's contracts encode it.
fn message(
    env: &Env,
    recipient: &Address,
    id: &BytesN<32>,
    refund_to: &Address,
    amount6: i128,
    fee6: i128,
    nonce: u8,
) -> Bytes {
    let word = |v: i128| {
        let mut w = [0u8; 32];
        w[16..].copy_from_slice(&v.to_be_bytes());
        w
    };
    let to = payload(recipient).1.to_array();
    let (kind, key) = payload(refund_to);
    let mut m = Bytes::new(env);
    m.extend_from_array(&1u32.to_be_bytes()); // version
    m.extend_from_array(&BASE_DOMAIN.to_be_bytes());
    m.extend_from_array(&27u32.to_be_bytes());
    m.extend_from_array(&[nonce; 32]);
    m.extend_from_array(&[2; 32]); // sender
    m.extend_from_array(&[3; 32]); // recipient: TokenMessengerMinter
    m.extend_from_array(&to); // destination caller
    m.extend_from_array(&2000u32.to_be_bytes()); // minimum finality
    m.extend_from_array(&2000u32.to_be_bytes()); // finality executed
    m.extend_from_array(&1u32.to_be_bytes()); // body version
    m.extend_from_array(&[4; 32]); // burn token
    m.extend_from_array(&to); // mint recipient
    m.extend_from_array(&word(amount6));
    m.extend_from_array(&[5; 32]); // message sender
    m.extend_from_array(&word(fee6)); // max fee
    m.extend_from_array(&word(fee6)); // fee executed
    m.extend_from_array(&word(0)); // expiration
    m.extend_from_array(b"CRD1");
    m.extend_from_array(&id.to_array());
    m.push_back(kind);
    m.extend_from_array(&key.to_array());
    m
}

// ---------- creating requests ----------

#[test]
fn create_stores_the_request() {
    let s = setup();
    let input = s.input(100 * ONE);
    let id = s.router.create_request(&s.payee, &input);
    let r = s.router.get_request(&id);
    assert_eq!((r.id, r.payee), (id, s.payee.clone()));
    assert_eq!((r.status, r.paid_at), (Status::Open, 0));
    assert_eq!(r.usdc_required, 100 * ONE);
    assert_eq!(r.fiat_code, input.fiat_code);
    assert_eq!((r.fiat_amount, r.fiat_floor), (500_000, 495_000));
    assert_eq!((r.anchor, r.quote_hash), (input.anchor, input.quote_hash));
}

#[test]
fn ids_are_unique_for_identical_requests() {
    let s = setup();
    let input = s.input(ONE);
    let a = s.router.create_request(&s.payee, &input);
    let b = s.router.create_request(&s.payee, &input);
    assert_ne!(a, b);
}

#[test]
fn another_payee_does_not_change_my_next_id() {
    // Two payees may create requests in the same ledger. Each simulated its own
    // ID first, so neither may depend on the other going through.
    let s = setup();
    let input = s.input(ONE);
    let expected = s.router.request_id(&s.payee, &0);
    let other = Address::generate(&s.env);
    let theirs = s.router.create_request(&other, &input);
    assert_eq!(s.router.create_request(&s.payee, &input), expected);
    assert_ne!(theirs, expected);
}

#[test]
fn a_payees_requests_can_be_listed() {
    let s = setup();
    assert_eq!(s.router.request_count(&s.payee), 0);
    let ids = [ONE, 2 * ONE, 3 * ONE].map(|usdc| s.request(usdc));
    assert_eq!(s.router.request_count(&s.payee), 3);
    for (index, id) in ids.iter().enumerate() {
        assert_eq!(&s.router.request_id(&s.payee, &(index as u64)), id);
    }
}

#[test]
fn invalid_amounts_are_rejected() {
    let s = setup();
    let cases: [fn(&mut RequestInput); 7] = [
        |i| i.fiat_floor = 0,
        |i| i.fiat_floor = -1,
        |i| i.fiat_floor = i.fiat_amount + 1,
        |i| i.fiat_amount = 0,
        |i| i.usdc_required = 0,
        |i| i.usdc_required = -1,
        |i| i.max_slippage_bps = 1_001,
    ];
    for change in cases {
        let mut i = s.input(ONE);
        change(&mut i);
        let r = s.router.try_create_request(&s.payee, &i);
        assert_eq!(err(r), Some(Error::InvalidInput));
    }
}

#[test]
fn boundary_amounts_are_accepted() {
    let s = setup();
    let mut i = s.input(1);
    i.fiat_floor = i.fiat_amount;
    i.max_slippage_bps = 1_000;
    i.quote_expires = 1_001;
    i.request_expires = 1_001;
    s.router.create_request(&s.payee, &i);
    i.request_expires = 1_000 + 30 * 86_400;
    s.router.create_request(&s.payee, &i);
}

#[test]
fn bad_expiries_are_rejected() {
    let s = setup();
    for (quote, request) in [
        (1_000, 5_000),
        (999, 5_000),
        (2_000, 1_999),
        (2_000, 1_001 + 30 * 86_400),
        (2_000, u64::MAX),
    ] {
        let mut i = s.input(ONE);
        (i.quote_expires, i.request_expires) = (quote, request);
        let r = s.router.try_create_request(&s.payee, &i);
        assert_eq!(err(r), Some(Error::BadExpiry), "{quote} {request}");
    }
}

// ---------- paying in USDC ----------

#[test]
fn usdc_payment_settles_and_refunds_excess() {
    let s = setup();
    let id = s.request(100 * ONE);
    let usdc = &s.usdc.address;
    let r = s.router.pay(&s.payer, &id, usdc, &(105 * ONE), &0);
    assert_eq!((r.amount_in, r.usdc_out), (105 * ONE, 105 * ONE));
    assert_eq!((r.refund, r.source_domain), (5 * ONE, 27));
    assert_eq!(s.usdc.balance(&s.payee), 100 * ONE);
    assert_eq!(s.usdc.balance(&s.payer), START - 100 * ONE);
    assert_eq!(s.router.get_receipt(&id), r);
    let req = s.router.get_request(&id);
    assert_eq!((req.status, req.paid_at), (Status::Paid, 1_000));
    s.assert_router_empty();
}

#[test]
fn exact_payment_has_no_refund() {
    let s = setup();
    let id = s.request(100 * ONE);
    assert_eq!(s.pay_usdc(&id, 100 * ONE), None);
    assert_eq!(s.router.get_receipt(&id).refund, 0);
    s.assert_router_empty();
}

#[test]
fn underpayment_is_rejected() {
    let s = setup();
    let id = s.request(100 * ONE);
    let e = s.pay_usdc(&id, 100 * ONE - 1);
    assert_eq!(e, Some(Error::InsufficientPayment));
    assert_eq!(s.status(&id), Status::Open);
    s.assert_untouched();
}

#[test]
fn double_payment_is_rejected() {
    let s = setup();
    let id = s.request(100 * ONE);
    s.pay_usdc(&id, 100 * ONE);
    assert_eq!(s.pay_usdc(&id, 100 * ONE), Some(Error::NotOpen));
    assert_eq!(s.usdc.balance(&s.payee), 100 * ONE);
}

#[test]
fn deadline_is_inclusive() {
    let s = setup();
    let id = s.request(ONE);
    s.env.ledger().set_timestamp(5_001);
    assert_eq!(s.pay_usdc(&id, ONE), Some(Error::RequestExpired));
    s.assert_untouched();
    s.env.ledger().set_timestamp(5_000);
    assert_eq!(s.pay_usdc(&id, ONE), None);
}

#[test]
fn unknown_request_is_rejected() {
    let s = setup();
    let id = BytesN::random(&s.env);
    let e = Some(Error::UnknownRequest);
    assert_eq!(s.pay_usdc(&id, ONE), e);
    assert_eq!(err(s.router.try_get_request(&id)), e);
    assert_eq!(err(s.router.try_get_receipt(&id)), e);
    s.assert_untouched();
}

#[test]
fn nonsense_payment_amounts_are_rejected() {
    let s = setup();
    let id = s.request(ONE);
    for (amount, min) in [(0, 0), (-1, 0), (ONE, -1)] {
        let e = s.pay(&id, &s.usdc.address, amount, min);
        assert_eq!(e, Some(Error::InvalidInput));
    }
    s.assert_untouched();
}

// ---------- paying in another coin ----------

#[test]
fn coin_payment_swaps_and_refunds_in_usdc() {
    let s = setup();
    s.adapter.set_bps(&9_990);
    let id = s.request(100 * ONE);
    let coin = &s.coin.address;
    let r = s
        .router
        .pay(&s.payer, &id, coin, &(101 * ONE), &(100 * ONE));
    assert_eq!(r.usdc_out, 101 * ONE * 9_990 / 10_000);
    assert_eq!(r.refund, r.usdc_out - 100 * ONE);
    assert_eq!(r.asset_in, s.coin.address);
    assert_eq!(s.coin.balance(&s.payer), START - 101 * ONE);
    assert_eq!(s.usdc.balance(&s.payer), START + r.refund);
    assert_eq!(s.usdc.balance(&s.payee), 100 * ONE);
    s.assert_router_empty();
}

#[test]
fn unlisted_coin_is_rejected() {
    let s = setup();
    let id = s.request(ONE);
    let other = s
        .env
        .register_stellar_asset_contract_v2(s.admin.clone())
        .address();
    assert_eq!(s.router.get_adapter(&other), None);
    assert_eq!(s.pay(&id, &other, ONE, 0), Some(Error::AssetNotAllowed));
    s.assert_untouched();
}

#[test]
fn output_is_measured_not_trusted() {
    let s = setup(); // the mock adapter always claims i128::MAX
    s.adapter.set_bps(&9_000);
    let id = s.request(100 * ONE);
    let e = s.pay_coin(&id, 100 * ONE, 95 * ONE);
    assert_eq!(e, Some(Error::SlippageExceeded));
    let e = s.pay_coin(&id, 100 * ONE, 0);
    assert_eq!(e, Some(Error::InsufficientPayment));
    s.assert_untouched();
}

#[test]
fn guard_failures_keep_their_own_code() {
    let s = setup();
    let id = s.request(ONE);
    for e in [
        Error::PegBroken,
        Error::StaleOracle,
        Error::QuorumFailed,
        Error::RateDeviation,
        Error::FeedNotConfigured,
    ] {
        s.guard.set(&(e as u32), &0);
        assert_eq!(s.pay_coin(&id, 2 * ONE, 0), Some(e));
        s.guard.set(&0, &(e as u32));
        assert_eq!(s.pay_coin(&id, 2 * ONE, 0), Some(e));
        s.assert_untouched();
    }
}

#[test]
fn a_crashing_guard_blocks_the_payment() {
    let s = setup();
    let id = s.request(ONE);
    s.guard.set(&u32::MAX, &0);
    assert_eq!(s.pay_coin(&id, 2 * ONE, 0), Some(Error::GuardFailed));
    s.assert_untouched();
}

#[test]
fn usdc_payments_do_not_depend_on_the_guard() {
    let s = setup();
    let id = s.request(ONE);
    s.guard.set(&101, &101);
    assert_eq!(s.pay_usdc(&id, ONE), None);
}

// ---------- CCTP ----------

#[test]
fn cctp_settles_net_of_fees_and_scales_decimals() {
    let s = setup();
    let id = s.request(100 * ONE);
    let m = s.message(&id, 101_000_000, 10_001, 1);
    let r = s.router.settle_cctp(&m, &s.att());
    assert_eq!(r.usdc_out, 100_989_999 * 10);
    assert_eq!(r.refund, r.usdc_out - 100 * ONE);
    assert_eq!(r.source_domain, BASE_DOMAIN);
    assert_eq!(r.payer, s.payer);
    assert_eq!(s.usdc.balance(&s.payee), 100 * ONE);
    assert_eq!(s.usdc.balance(&s.payer), START + r.refund);
    assert_eq!(s.status(&id), Status::Paid);
    s.assert_router_empty();
}

#[test]
fn cctp_replay_is_rejected() {
    let s = setup();
    let id = s.request(ONE);
    let m = s.message(&id, 1_000_000, 0, 1);
    assert_eq!(s.settle(&m), None);
    assert_eq!(s.settle(&m), Some(Error::MessageUsed));
    assert_eq!(s.refund(&m), Some(Error::MessageUsed));
    assert_eq!(s.usdc.balance(&s.payee), ONE);
}

#[test]
fn cctp_for_another_recipient_is_rejected() {
    let s = setup();
    let id = s.request(ONE);
    let m = message(&s.env, &s.guard.address, &id, &s.payer, 1_000_000, 0, 1);
    assert_eq!(s.settle(&m), Some(Error::WrongRecipient));
    assert_eq!(s.refund(&m), Some(Error::WrongRecipient));
    s.assert_untouched();
}

#[test]
fn cctp_with_a_bad_attestation_changes_nothing() {
    let s = setup();
    let id = s.request(ONE);
    let m = s.message(&id, 1_000_000, 0, 1);
    let bad = Bytes::new(&s.env);
    assert!(s.router.try_settle_cctp(&m, &bad).is_err());
    s.assert_untouched();
    assert_eq!(s.settle(&m), None); // the nonce was not used up
}

/// A payment from Base Sepolia that settled on testnet, as Circle signed it
/// (Stellar transaction 4bfe6f07207b1928ec1fba419b960f1a77c46e315390e84dfd8eac69cd3b0fc4).
#[test]
fn a_real_circle_message_parses() {
    let env = new_env();
    let hex = include_str!("../testdata/base_sepolia_message.hex").trim();
    let raw: std::vec::Vec<u8> = (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
        .collect();
    let m = cctp::parse(&env, &Bytes::from_slice(&env, &raw)).unwrap();

    let router = Address::from_str(
        &env,
        "CDSTC3CA7R32BB7A777OHGW7IMNTCVX4OKOBRTQR37JM66UA6QK4TSEX",
    );
    let payer = Address::from_str(
        &env,
        "GBRTEPBCNPY24JQ2J6YKRNIF63GWHCHYZGPQ2EQO6JQT3HQEEKQXQC5Z",
    );
    assert!(cctp::is_contract(&router, &m.mint_recipient));
    assert_eq!((m.source_domain, m.refund_to), (BASE_DOMAIN, payer));
    assert_eq!(m.request_id.to_array()[..4], [0x20, 0x63, 0x93, 0xa6]);
    assert_eq!(m.nonce.to_array()[..4], [0x20, 0x0a, 0x04, 0x45]);
}

#[test]
fn malformed_cctp_messages_are_rejected() {
    let s = setup();
    let id = s.request(ONE);
    let good = s.message(&id, 1_000_000, 0, 1);
    let mut long = good.clone();
    long.push_back(0);
    let mut tag = good.clone();
    tag.set(376, b'X');
    let mut kind = good.clone();
    kind.set(376 + 36, 2);
    let short = good.slice(0..good.len() - 1);
    for m in [Bytes::new(&s.env), short, long, tag, kind] {
        assert_eq!(s.settle(&m), Some(Error::InvalidMessage));
        assert_eq!(s.refund(&m), Some(Error::InvalidMessage));
    }
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]

    /// Anyone can submit a message, so no input may crash the parser.
    #[test]
    fn any_bytes_parse_or_are_rejected(
        mut raw in proptest::collection::vec(any::<u8>(), 440..450),
        tagged: bool,
        kind in 0u8..4,
    ) {
        let env = new_env();
        if tagged {
            raw[376..380].copy_from_slice(b"CRD1");
        }
        raw[412] = kind;
        let valid = raw.len() == 445 && &raw[376..380] == b"CRD1" && kind < 2;
        match cctp::parse(&env, &Bytes::from_slice(&env, &raw)) {
            Ok(m) => {
                prop_assert!(valid);
                prop_assert_eq!(&m.request_id.to_array()[..], &raw[380..412]);
                prop_assert_eq!(&payload(&m.refund_to).1.to_array()[..], &raw[413..445]);
                prop_assert_eq!(&m.mint_recipient.to_array()[..], &raw[184..216]);
            }
            Err(e) => {
                prop_assert!(!valid);
                prop_assert_eq!(e, Error::InvalidMessage);
            }
        }
    }
}

#[test]
fn cctp_for_an_expired_request_is_refunded() {
    let s = setup();
    let id = s.request(ONE);
    let m = s.message(&id, 1_000_000, 0, 1);
    assert_eq!(s.refund(&m), Some(Error::StillPayable));
    s.env.ledger().set_timestamp(5_001);
    assert_eq!(s.settle(&m), Some(Error::RequestExpired));
    assert_eq!(s.router.refund_cctp(&m, &s.att()), ONE);
    assert_eq!(s.usdc.balance(&s.payer), START + ONE);
    assert_eq!(s.settle(&m), Some(Error::MessageUsed));
    assert_eq!(s.refund(&m), Some(Error::MessageUsed));
    s.assert_router_empty();
}

#[test]
fn cctp_for_paid_cancelled_or_unknown_requests_is_refunded() {
    let s = setup();
    let (paid, cancelled) = (s.request(ONE), s.request(ONE));
    s.pay_usdc(&paid, ONE);
    s.router.cancel(&cancelled);
    let before = s.usdc.balance(&s.payer);
    for (nonce, id, e) in [
        (1, paid, Error::NotOpen),
        (2, cancelled, Error::NotOpen),
        (3, BytesN::random(&s.env), Error::UnknownRequest),
    ] {
        let m = s.message(&id, 1_000_000, 0, nonce);
        assert_eq!(s.settle(&m), Some(e));
        assert_eq!(s.refund(&m), None);
    }
    assert_eq!(s.usdc.balance(&s.payer), before + 3 * ONE);
    s.assert_router_empty();
}

#[test]
fn cctp_underpayment_is_refunded_and_the_request_stays_open() {
    let s = setup();
    let id = s.request(ONE);
    let m = s.message(&id, 1_000_000, 1, 1);
    assert_eq!(s.settle(&m), Some(Error::InsufficientPayment));
    assert_eq!(s.refund(&m), None);
    assert_eq!(s.status(&id), Status::Open);
    s.assert_router_empty();
}

#[test]
fn an_empty_cctp_mint_is_not_a_refund() {
    let s = setup();
    let m = s.message(&BytesN::random(&s.env), 0, 0, 1);
    assert_eq!(s.refund(&m), Some(Error::InsufficientPayment));
}

// ---------- lifecycle ----------

#[test]
fn expire_only_works_after_the_deadline() {
    let s = setup();
    let id = s.request(ONE);
    s.env.ledger().set_timestamp(5_000);
    assert_eq!(err(s.router.try_expire(&id)), Some(Error::NotExpired));
    s.env.ledger().set_timestamp(5_001);
    s.router.expire(&id);
    assert_eq!(s.status(&id), Status::Expired);
    assert_eq!(err(s.router.try_expire(&id)), Some(Error::NotOpen));
}

#[test]
fn cancel_only_works_while_open() {
    let s = setup();
    let id = s.request(ONE);
    s.router.cancel(&id);
    assert_eq!(s.status(&id), Status::Cancelled);
    assert_eq!(s.pay_usdc(&id, ONE), Some(Error::NotOpen));
    assert_eq!(err(s.router.try_cancel(&id)), Some(Error::BadStatus));
}

#[test]
fn paid_can_be_held_then_cashed_out_once() {
    let s = setup();
    let id = s.request(ONE);
    let tx = BytesN::from_array(&s.env, &[9; 32]);
    let hold = || err(s.router.try_mark_held(&id));
    let cash = || err(s.router.try_mark_cashed_out(&id, &tx));
    let bad = Some(Error::BadStatus);
    assert_eq!((hold(), cash()), (bad, bad));
    s.pay_usdc(&id, ONE);
    assert_eq!(hold(), None);
    assert_eq!(s.status(&id), Status::Held);
    assert_eq!(hold(), bad);
    assert_eq!(cash(), None);
    assert_eq!(s.status(&id), Status::CashedOut);
    assert_eq!((hold(), cash()), (bad, bad));
}

#[test]
fn paid_can_be_cashed_out_directly() {
    let s = setup();
    let id = s.request(ONE);
    s.pay_usdc(&id, ONE);
    s.router.mark_cashed_out(&id, &BytesN::random(&s.env));
    assert_eq!(s.status(&id), Status::CashedOut);
}

// ---------- pause, authorization and events ----------

#[test]
fn pause_stops_everything_but_refunds() {
    let s = setup();
    let id = s.request(ONE);
    let stray = s.message(&BytesN::random(&s.env), 1_000_000, 0, 1);
    let m = s.message(&id, 1_000_000, 0, 2);
    let tx = BytesN::random(&s.env);
    let p = Some(Error::Paused);
    s.router.set_paused(&true);
    assert!(s.router.is_paused());
    let create = s.router.try_create_request(&s.payee, &s.input(ONE));
    assert_eq!(err(create), p);
    assert_eq!(s.pay_usdc(&id, ONE), p);
    assert_eq!(s.settle(&m), p);
    assert_eq!(err(s.router.try_expire(&id)), p);
    assert_eq!(err(s.router.try_cancel(&id)), p);
    assert_eq!(err(s.router.try_mark_held(&id)), p);
    assert_eq!(err(s.router.try_mark_cashed_out(&id, &tx)), p);
    s.assert_untouched();
    assert_eq!(s.refund(&stray), None);
    s.router.set_paused(&false);
    assert_eq!(s.settle(&m), None);
}

#[test]
fn each_call_needs_the_right_signer() {
    let s = setup();
    let (router, usdc) = (&s.router, &s.usdc.address);
    let tx = BytesN::random(&s.env);
    let signer = || {
        let auths = s.env.auths();
        assert_eq!(auths.len(), 1);
        auths[0].0.clone()
    };
    let id = s.request(ONE);
    assert_eq!(signer(), s.payee);
    router.pay(&s.payer, &id, usdc, &ONE, &0);
    assert_eq!(signer(), s.payer);
    router.mark_held(&id);
    assert_eq!(signer(), s.payee);
    router.mark_cashed_out(&id, &tx);
    assert_eq!(signer(), s.payee);
    let other = s.request(ONE);
    router.cancel(&other);
    assert_eq!(signer(), s.payee);
    router.set_paused(&false);
    assert_eq!(signer(), s.admin);
    router.set_adapter(usdc, usdc);
    assert_eq!(signer(), s.admin);
}

#[test]
fn nothing_privileged_works_without_a_signature() {
    let s = setup();
    let id = s.request(ONE);
    s.pay_usdc(&id, ONE);
    let open = s.request(ONE);
    let (router, usdc) = (&s.router, &s.usdc.address);
    let tx = BytesN::from_array(&s.env, &[1; 32]);
    s.env.set_auths(&[]);
    assert!(router.try_set_paused(&true).is_err());
    assert!(router.try_set_adapter(usdc, usdc).is_err());
    assert!(router.try_cancel(&open).is_err());
    assert!(router.try_mark_held(&id).is_err());
    assert!(router.try_mark_cashed_out(&id, &tx).is_err());
    assert!(router.try_create_request(&s.payee, &s.input(ONE)).is_err());
    assert!(router.try_pay(&s.payer, &open, usdc, &ONE, &0).is_err());
    assert_eq!(s.status(&id), Status::Paid);
    assert_eq!(s.status(&open), Status::Open);
}

#[test]
fn relaying_cctp_needs_no_signature() {
    let s = setup();
    let id = s.request(ONE);
    let m = s.message(&id, 1_000_000, 0, 1);
    s.env.set_auths(&[]);
    assert_eq!(s.settle(&m), None);
}

#[test]
fn settlement_emits_one_paid_event_with_the_receipt() {
    let s = setup();
    let id = s.request(ONE);
    let receipt = s.router.pay(&s.payer, &id, &s.usdc.address, &ONE, &0);
    let events = s.env.events().all().filter_by_contract(&s.router.address);
    let expected = Paid { id, receipt }.to_xdr(&s.env, &s.router.address);
    assert_eq!(events.events(), [expected]);
}

// ---------- properties ----------

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 64,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    /// USDC in always equals payee amount plus refund, to the last unit.
    #[test]
    fn usdc_is_conserved(required in 1..START, extra in 0..START) {
        let s = setup();
        let amount = (required + extra).min(START);
        let id = s.request(required);
        let r = s.router.pay(&s.payer, &id, &s.usdc.address, &amount, &0);
        prop_assert_eq!(r.refund + required, r.usdc_out);
        prop_assert_eq!(s.usdc.balance(&s.payee), required);
        prop_assert_eq!(s.usdc.balance(&s.payer), START - required);
        s.assert_router_empty();
    }

    /// The same holds through a swap at any rate, or the payment fails cleanly.
    #[test]
    fn swaps_conserve_or_revert(required in 1..START, amount in 1..START, bps in 1i128..10_000) {
        let s = setup();
        s.adapter.set_bps(&bps);
        let id = s.request(required);
        let out = amount * bps / 10_000;
        let e = s.pay_coin(&id, amount, 0);
        if out >= required {
            prop_assert_eq!(e, None);
            prop_assert_eq!(s.usdc.balance(&s.payee), required);
            prop_assert_eq!(s.usdc.balance(&s.payer), START + out - required);
            s.assert_router_empty();
        } else {
            prop_assert_eq!(e, Some(Error::InsufficientPayment));
            s.assert_untouched();
        }
    }

    /// CCTP's 6 decimals become Stellar's 7 with no drift.
    #[test]
    fn cctp_decimals_do_not_drift(amount6 in 2i128..1_000_000_000, fee_bps in 0i128..100) {
        let s = setup();
        let fee6 = amount6 * fee_bps / 10_000;
        let required = (amount6 - fee6) * 10;
        let id = s.request(required);
        let r = s.router.settle_cctp(&s.message(&id, amount6, fee6, 1), &s.att());
        prop_assert_eq!((r.usdc_out, r.refund), (required, 0));
        s.assert_router_empty();
    }

    /// Arbitrary bytes never get past the parser and never trap the host.
    #[test]
    fn random_messages_fail_cleanly(raw in proptest::collection::vec(any::<u8>(), 0..600)) {
        let env = new_env();
        let m = Bytes::from_slice(&env, &raw);
        prop_assert_eq!(cctp::parse(&env, &m).unwrap_err(), Error::InvalidMessage);
    }

    /// Changing any one byte of a message either parses or fails by name.
    #[test]
    fn mutated_messages_never_trap(at in 0u32..445, value in any::<u8>()) {
        let s = setup();
        let mut m = s.message(&BytesN::from_array(&s.env, &[8; 32]), 1_000_000, 0, 1);
        m.set(at, value);
        if let Err(e) = cctp::parse(&s.env, &m) {
            prop_assert_eq!(e, Error::InvalidMessage);
        }
    }
}
