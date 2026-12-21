//! Corridor router: payment requests, atomic settlement and receipts.
//!
//! The router is non-custodial. Every call that moves USDC in also moves all of
//! it out, to the payee and back to the payer, or the whole call reverts.
#![no_std]

#[cfg(not(feature = "fuzz"))]
mod cctp;
#[cfg(feature = "fuzz")]
pub mod cctp;
mod types;

#[cfg(test)]
mod test;

pub use types::*;

use corridor_interfaces::{DexAdapterClient, MessageTransmitterClient, PriceGuardClient};
use soroban_sdk::{
    contract, contractimpl, panic_with_error,
    token::TokenClient,
    xdr::{ScErrorType, ToXdr},
    Address, Bytes, BytesN, Env, InvokeError,
};

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 30 * DAY_LEDGERS;
/// Stellar's CCTP domain, used as the source domain of on-Stellar payments.
const STELLAR_DOMAIN: u32 = 27;
const MAX_SLIPPAGE_BPS: u32 = 1_000;
const MAX_REQUEST_SECS: u64 = 30 * 24 * 60 * 60;

#[contract]
pub struct CorridorRouter;

#[contractimpl]
impl CorridorRouter {
    pub fn __constructor(
        env: Env,
        admin: Address,
        usdc: Address,
        guard: Address,
        transmitter: Address,
    ) {
        let s = env.storage().instance();
        s.set(&DataKey::Admin, &admin);
        s.set(&DataKey::Usdc, &usdc);
        s.set(&DataKey::Guard, &guard);
        s.set(&DataKey::Transmitter, &transmitter);
        s.set(&DataKey::Paused, &false);
        // The deployer pays rent for the contract and its code here. Later top-ups
        // are the operator's job (`stellar contract extend`): doing it inside user
        // calls would charge one unlucky user about 30 XLM.
        s.extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
    }

    // ---------- admin ----------

    /// Allows `asset` as a payment coin, swapped to USDC through `adapter`.
    pub fn set_adapter(env: Env, asset: Address, adapter: Address) {
        config(&env, &DataKey::Admin).require_auth();
        env.storage()
            .instance()
            .set(&DataKey::Adapter(asset.clone()), &adapter);
        AdapterSet { asset, adapter }.publish(&env);
    }

    pub fn set_paused(env: Env, paused: bool) {
        config(&env, &DataKey::Admin).require_auth();
        env.storage().instance().set(&DataKey::Paused, &paused);
        PausedSet { paused }.publish(&env);
    }

    // ---------- payee ----------

    pub fn create_request(env: Env, payee: Address, input: RequestInput) -> BytesN<32> {
        payee.require_auth();
        require_live(&env);

        if input.fiat_floor <= 0
            || input.fiat_floor > input.fiat_amount
            || input.usdc_required <= 0
            || input.max_slippage_bps > MAX_SLIPPAGE_BPS
        {
            panic_with_error!(&env, Error::InvalidInput);
        }
        let now = env.ledger().timestamp();
        if input.quote_expires <= now
            || input.request_expires < input.quote_expires
            || input.request_expires > now.saturating_add(MAX_REQUEST_SECS)
        {
            panic_with_error!(&env, Error::BadExpiry);
        }

        let id = next_id(&env, &payee);
        let req = PaymentRequest {
            id: id.clone(),
            payee: payee.clone(),
            fiat_code: input.fiat_code,
            fiat_amount: input.fiat_amount,
            fiat_floor: input.fiat_floor,
            usdc_required: input.usdc_required,
            anchor: input.anchor,
            quote_hash: input.quote_hash,
            quote_expires: input.quote_expires,
            request_expires: input.request_expires,
            max_slippage_bps: input.max_slippage_bps,
            status: Status::Open,
            paid_at: 0,
        };
        save_request(&env, &req);
        Created {
            id: id.clone(),
            payee,
            usdc_required: req.usdc_required,
        }
        .publish(&env);
        id
    }

    /// Withdraws a request nobody has paid yet.
    pub fn cancel(env: Env, id: BytesN<32>) {
        transition(&env, &id, &[Status::Open], Status::Cancelled);
        Cancelled { id }.publish(&env);
    }

    /// Records the anchor payout for a paid or held request.
    pub fn mark_cashed_out(env: Env, id: BytesN<32>, anchor_tx: BytesN<32>) {
        transition(&env, &id, &[Status::Paid, Status::Held], Status::CashedOut);
        Cashout { id, anchor_tx }.publish(&env);
    }

    /// Records that a re-quote fell below the floor, so the payee keeps USDC.
    pub fn mark_held(env: Env, id: BytesN<32>) {
        transition(&env, &id, &[Status::Paid], Status::Held);
        Held { id }.publish(&env);
    }

    // ---------- payer ----------

    /// Pays a request from Stellar in USDC or an allowlisted coin.
    pub fn pay(
        env: Env,
        payer: Address,
        id: BytesN<32>,
        asset: Address,
        amount_in: i128,
        min_usdc: i128,
    ) -> Receipt {
        payer.require_auth();
        require_live(&env);
        if amount_in <= 0 || min_usdc < 0 {
            panic_with_error!(&env, Error::InvalidInput);
        }
        let req = load_open(&env, &id);

        let usdc_out = if asset == config(&env, &DataKey::Usdc) {
            TokenClient::new(&env, &asset).transfer(
                &payer,
                env.current_contract_address(),
                &amount_in,
            );
            amount_in
        } else {
            swap_to_usdc(&env, &req, &payer, &asset, amount_in, min_usdc)
        };
        settle(&env, req, payer, asset, amount_in, usdc_out, STELLAR_DOMAIN)
    }

    /// Redeems a CCTP burn and settles the request named in its hook data.
    /// Anyone may relay it; the message alone decides where the money goes.
    pub fn settle_cctp(env: Env, message: Bytes, attestation: Bytes) -> Receipt {
        require_live(&env);
        let inbound = open_message(&env, &message);
        let req = load_open(&env, &inbound.request_id);
        let minted = redeem(&env, &inbound, &message, &attestation);
        settle(
            &env,
            req,
            inbound.refund_to,
            config(&env, &DataKey::Usdc),
            minted,
            minted,
            inbound.source_domain,
        )
    }

    /// Returns a CCTP payment that can no longer settle (request expired, paid,
    /// cancelled or unknown, or too little sent) to the refund address in its
    /// hook data. Works while paused, so a pause can never trap a payer's funds.
    pub fn refund_cctp(env: Env, message: Bytes, attestation: Bytes) -> i128 {
        let inbound = open_message(&env, &message);
        let minted = redeem(&env, &inbound, &message, &attestation);
        if minted <= 0 {
            panic_with_error!(&env, Error::InsufficientPayment);
        }
        let payable = find_request(&env, &inbound.request_id)
            .is_some_and(|r| check_open(&env, &r).is_ok() && minted >= r.usdc_required);
        if payable {
            panic_with_error!(&env, Error::StillPayable);
        }
        TokenClient::new(&env, &config(&env, &DataKey::Usdc)).transfer(
            &env.current_contract_address(),
            &inbound.refund_to,
            &minted,
        );
        Refunded {
            id: inbound.request_id,
            to: inbound.refund_to,
            amount: minted,
        }
        .publish(&env);
        minted
    }

    // ---------- anyone ----------

    /// Marks an unpaid request expired once its deadline has passed.
    pub fn expire(env: Env, id: BytesN<32>) {
        require_live(&env);
        let mut req = load_request(&env, &id);
        if req.status != Status::Open {
            panic_with_error!(&env, Error::NotOpen);
        }
        if env.ledger().timestamp() <= req.request_expires {
            panic_with_error!(&env, Error::NotExpired);
        }
        req.status = Status::Expired;
        save_request(&env, &req);
        Expired { id }.publish(&env);
    }

    pub fn get_request(env: Env, id: BytesN<32>) -> PaymentRequest {
        load_request(&env, &id)
    }

    /// How many requests `payee` has created.
    pub fn request_count(env: Env, payee: Address) -> u64 {
        request_count(&env, &payee)
    }

    /// The ID of the payee's request number `index`, counted from 0. With
    /// `request_count`, this lists a payee's requests without an indexer.
    pub fn request_id(env: Env, payee: Address, index: u64) -> BytesN<32> {
        id_at(&env, &payee, index)
    }

    pub fn get_receipt(env: Env, id: BytesN<32>) -> Receipt {
        env.storage()
            .persistent()
            .get(&DataKey::Receipt(id))
            .unwrap_or_else(|| panic_with_error!(&env, Error::UnknownRequest))
    }

    pub fn is_paused(env: Env) -> bool {
        paused(&env)
    }

    /// The adapter for `asset`, or `None` if the coin is not accepted.
    pub fn get_adapter(env: Env, asset: Address) -> Option<Address> {
        env.storage().instance().get(&DataKey::Adapter(asset))
    }
}

// ---------- settlement ----------

/// Swaps the payer's coin to USDC held by the router, inside the price guard.
fn swap_to_usdc(
    env: &Env,
    req: &PaymentRequest,
    payer: &Address,
    asset: &Address,
    amount_in: i128,
    min_usdc: i128,
) -> i128 {
    let adapter: Address = env
        .storage()
        .instance()
        .get(&DataKey::Adapter(asset.clone()))
        .unwrap_or_else(|| panic_with_error!(env, Error::AssetNotAllowed));
    let guard = PriceGuardClient::new(env, &config(env, &DataKey::Guard));

    // A depegged coin is rejected before anything moves.
    pass_guard(env, guard.try_check_peg(asset));

    let me = env.current_contract_address();
    let usdc = config(env, &DataKey::Usdc);
    let usdc_token = TokenClient::new(env, &usdc);
    TokenClient::new(env, asset).transfer(payer, &adapter, &amount_in);

    // Measure what arrived instead of trusting the adapter's return value.
    let before = usdc_token.balance(&me);
    DexAdapterClient::new(env, &adapter).swap_exact_in(&me, asset, &usdc, &amount_in);
    let out = usdc_token.balance(&me) - before;
    if out < min_usdc {
        panic_with_error!(env, Error::SlippageExceeded);
    }
    pass_guard(
        env,
        guard.try_check_rate(asset, &amount_in, &out, &req.max_slippage_bps),
    );
    out
}

/// Re-raises a guard failure with the guard's own code, so the failed
/// transaction names the check that blocked it.
fn pass_guard<E>(
    env: &Env,
    result: Result<Result<(), E>, Result<soroban_sdk::Error, InvokeError>>,
) {
    match result {
        Ok(Ok(())) => {}
        Err(Ok(e)) if e.is_type(ScErrorType::Contract) => panic_with_error!(env, e),
        _ => panic_with_error!(env, Error::GuardFailed),
    }
}

/// Parses a CCTP message and checks it is new and addressed to this router.
fn open_message(env: &Env, message: &Bytes) -> cctp::Inbound {
    let inbound = cctp::parse(env, message).unwrap_or_else(|e| panic_with_error!(env, e));
    if !cctp::is_contract(&env.current_contract_address(), &inbound.mint_recipient) {
        panic_with_error!(env, Error::WrongRecipient);
    }
    if env
        .storage()
        .persistent()
        .has(&DataKey::CctpUsed(inbound.nonce.clone()))
    {
        panic_with_error!(env, Error::MessageUsed);
    }
    inbound
}

/// Has Circle verify the attestation and mint to the router. Returns the USDC
/// that actually arrived, net of CCTP fees and in Stellar's 7 decimals.
fn redeem(env: &Env, inbound: &cctp::Inbound, message: &Bytes, attestation: &Bytes) -> i128 {
    let used = DataKey::CctpUsed(inbound.nonce.clone());
    env.storage().persistent().set(&used, &true);
    extend(env, &used);

    let me = env.current_contract_address();
    let usdc = TokenClient::new(env, &config(env, &DataKey::Usdc));
    let before = usdc.balance(&me);
    MessageTransmitterClient::new(env, &config(env, &DataKey::Transmitter)).receive_message(
        &me,
        message,
        attestation,
    );
    usdc.balance(&me) - before
}

/// Pays the payee exactly what they asked for and returns the rest.
fn settle(
    env: &Env,
    mut req: PaymentRequest,
    payer: Address,
    asset_in: Address,
    amount_in: i128,
    usdc_out: i128,
    source_domain: u32,
) -> Receipt {
    if usdc_out < req.usdc_required {
        panic_with_error!(env, Error::InsufficientPayment);
    }
    let refund = usdc_out - req.usdc_required;
    let me = env.current_contract_address();
    let usdc = TokenClient::new(env, &config(env, &DataKey::Usdc));
    usdc.transfer(&me, &req.payee, &req.usdc_required);
    if refund > 0 {
        usdc.transfer(&me, &payer, &refund);
    }

    req.status = Status::Paid;
    req.paid_at = env.ledger().timestamp();
    save_request(env, &req);

    let receipt = Receipt {
        request_id: req.id.clone(),
        payer,
        asset_in,
        amount_in,
        usdc_out,
        refund,
        source_domain,
        ledger: env.ledger().sequence(),
    };
    let key = DataKey::Receipt(req.id.clone());
    env.storage().persistent().set(&key, &receipt);
    extend(env, &key);
    Paid {
        id: req.id,
        receipt: receipt.clone(),
    }
    .publish(env);
    receipt
}

// ---------- requests ----------

/// Takes the payee's next request ID. The count is per payee: with a shared
/// one, two payees creating requests in the same ledger would both simulate the
/// same count, and the second transaction would fail.
fn next_id(env: &Env, payee: &Address) -> BytesN<32> {
    let key = DataKey::RequestCount(payee.clone());
    let index = request_count(env, payee);
    env.storage().persistent().set(&key, &(index + 1));
    extend(env, &key);
    id_at(env, payee, index)
}

fn request_count(env: &Env, payee: &Address) -> u64 {
    env.storage()
        .persistent()
        .get(&DataKey::RequestCount(payee.clone()))
        .unwrap_or(0)
}

fn id_at(env: &Env, payee: &Address, index: u64) -> BytesN<32> {
    // Binding the router's address keeps IDs unique across deployments.
    let mut seed = env.current_contract_address().to_xdr(env);
    seed.append(&payee.clone().to_xdr(env));
    seed.extend_from_array(&index.to_be_bytes());
    env.crypto().sha256(&seed).into()
}

/// Moves a request to a new status on the payee's authority.
fn transition(env: &Env, id: &BytesN<32>, from: &[Status], to: Status) {
    require_live(env);
    let mut req = load_request(env, id);
    req.payee.require_auth();
    if !from.contains(&req.status) {
        panic_with_error!(env, Error::BadStatus);
    }
    req.status = to;
    save_request(env, &req);
}

fn find_request(env: &Env, id: &BytesN<32>) -> Option<PaymentRequest> {
    env.storage()
        .persistent()
        .get(&DataKey::Request(id.clone()))
}

fn load_request(env: &Env, id: &BytesN<32>) -> PaymentRequest {
    find_request(env, id).unwrap_or_else(|| panic_with_error!(env, Error::UnknownRequest))
}

fn check_open(env: &Env, req: &PaymentRequest) -> Result<(), Error> {
    if req.status != Status::Open {
        Err(Error::NotOpen)
    } else if env.ledger().timestamp() > req.request_expires {
        Err(Error::RequestExpired)
    } else {
        Ok(())
    }
}

fn load_open(env: &Env, id: &BytesN<32>) -> PaymentRequest {
    let req = load_request(env, id);
    if let Err(e) = check_open(env, &req) {
        panic_with_error!(env, e);
    }
    req
}

fn save_request(env: &Env, req: &PaymentRequest) {
    let key = DataKey::Request(req.id.clone());
    env.storage().persistent().set(&key, req);
    extend(env, &key);
}

// ---------- config ----------

fn config(env: &Env, key: &DataKey) -> Address {
    env.storage().instance().get(key).unwrap()
}

fn paused(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::Paused)
        .unwrap_or(false)
}

/// Runs at the start of every state-changing call that a pause should stop.
fn require_live(env: &Env) {
    if paused(env) {
        panic_with_error!(env, Error::Paused);
    }
}

fn extend(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
}
