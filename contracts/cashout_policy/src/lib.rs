//! Cash-out policy for a payee's smart account (an OpenZeppelin policy).
//!
//! A payee's account gives Corridor's cash-out service a key of its own, in a
//! context rule guarded by this policy. With that key the service can only:
//!
//! - pay a paid request's USDC to the request's locked anchor, at most the
//!   request's amount, before the request's deadline, once per request;
//! - mark that request cashed out, or mark one of the payee's requests held;
//! - prove control of the account to an anchor (SEP-45 web auth).
//!
//! Everything else fails. A stolen service key can at worst pay a request's
//! own anchor what the payee was paid for it.
//!
//! The USDC transfer does not name a request, so a request is first `arm`ed:
//! anyone may arm a request, because arming only reads the router.
#![no_std]

#[cfg(test)]
mod test;

use corridor_interfaces::{CorridorRouterClient, Status};
use soroban_sdk::{
    auth::{Context, ContractContext},
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    symbol_short, Address, BytesN, Env, IntoVal, MuxedAddress, Symbol, TryFromVal, Val, Vec,
};
use stellar_accounts::{
    policies::Policy,
    smart_account::{ContextRule, Signer},
};

const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const TTL_EXTEND: u32 = 30 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The payment goes somewhere other than the request's anchor.
    AnchorNotAllowed = 201,
    /// The payment is larger than the request.
    OverLimit = 202,
    /// The request's deadline has passed.
    PastDeadline = 203,
    /// The request was already cashed out through this policy.
    AlreadyUsed = 204,
    /// The cash-out key may not make this call.
    NotAllowed = 205,
    /// No request is armed for this account.
    NotArmed = 206,
    /// The request belongs to another payee.
    NotPayee = 207,
    /// The request has not been paid.
    NotPaid = 208,
    NotInstalled = 209,
    AlreadyInstalled = 210,
}

/// What the policy is installed with.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CashoutParams {
    pub router: Address,
    pub usdc: Address,
    /// SEP-45 web auth contracts of the anchors the account cashes out with.
    pub web_auth: Vec<Address>,
}

/// The one payment the cash-out key may make next.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Allowance {
    pub request_id: BytesN<32>,
    pub anchor: Address,
    pub amount: i128,
    pub deadline: u64,
}

#[contracttype]
pub enum DataKey {
    Params(Address),
    Armed(Address),
    Used(Address, BytesN<32>),
}

#[contractevent]
pub struct Armed {
    #[topic]
    pub account: Address,
    #[topic]
    pub request_id: BytesN<32>,
    pub anchor: Address,
    pub amount: i128,
}

#[contractevent]
pub struct CashoutPaid {
    #[topic]
    pub account: Address,
    #[topic]
    pub request_id: BytesN<32>,
    pub to: MuxedAddress,
    pub amount: i128,
}

#[contract]
pub struct CashoutPolicy;

#[contractimpl]
impl CashoutPolicy {
    /// Lets the cash-out key pay `request_id` once. Anyone may call this: the
    /// router says who was paid, how much and through which anchor.
    pub fn arm(e: Env, account: Address, request_id: BytesN<32>) {
        let params = params(&e, &account);
        let req = CorridorRouterClient::new(&e, &params.router).get_request(&request_id);
        if req.payee != account {
            panic_with_error!(&e, Error::NotPayee);
        }
        if !matches!(req.status, Status::Paid | Status::Held) {
            panic_with_error!(&e, Error::NotPaid);
        }
        if used(&e, &account, &request_id) {
            panic_with_error!(&e, Error::AlreadyUsed);
        }
        if e.ledger().timestamp() > req.request_expires {
            panic_with_error!(&e, Error::PastDeadline);
        }
        let allowance = Allowance {
            request_id: request_id.clone(),
            anchor: req.anchor.clone(),
            amount: req.usdc_required,
            deadline: req.request_expires,
        };
        set(&e, &DataKey::Armed(account.clone()), &allowance);
        Armed {
            account,
            request_id,
            anchor: req.anchor,
            amount: req.usdc_required,
        }
        .publish(&e);
    }

    pub fn get_armed(e: Env, account: Address) -> Option<Allowance> {
        e.storage().persistent().get(&DataKey::Armed(account))
    }

    pub fn is_used(e: Env, account: Address, request_id: BytesN<32>) -> bool {
        used(&e, &account, &request_id)
    }
}

#[contractimpl]
impl Policy for CashoutPolicy {
    type AccountParams = CashoutParams;

    fn enforce(
        e: &Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        _context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        if authenticated_signers.is_empty() {
            panic_with_error!(e, Error::NotAllowed);
        }
        let params = params(e, &smart_account);
        let Context::Contract(ContractContext {
            contract,
            fn_name,
            args,
        }) = context
        else {
            panic_with_error!(e, Error::NotAllowed)
        };

        if contract == params.usdc && fn_name == symbol_short!("transfer") {
            pay_anchor(e, &smart_account, &args);
        } else if contract == params.router && fn_name == Symbol::new(e, "mark_cashed_out") {
            // Only a request this policy paid out can be recorded as cashed out.
            let id: BytesN<32> = arg(e, &args, 0);
            if !used(e, &smart_account, &id) {
                panic_with_error!(e, Error::NotAllowed);
            }
        } else if contract == params.router && fn_name == symbol_short!("mark_held") {
            // Holding keeps the USDC with the payee; the router checks the status.
        } else if params.web_auth.contains(&contract)
            && fn_name == Symbol::new(e, "web_auth_verify")
        {
            // Signing in to an anchor moves no money.
        } else {
            panic_with_error!(e, Error::NotAllowed);
        }
    }

    fn install(e: &Env, params: CashoutParams, _context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        let key = DataKey::Params(smart_account);
        if e.storage().persistent().has(&key) {
            panic_with_error!(e, Error::AlreadyInstalled);
        }
        set(e, &key, &params);
    }

    fn uninstall(e: &Env, _context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        e.storage()
            .persistent()
            .remove(&DataKey::Params(smart_account.clone()));
        e.storage()
            .persistent()
            .remove(&DataKey::Armed(smart_account));
    }
}

/// The USDC payment to the anchor: `transfer(from, to, amount)`.
fn pay_anchor(e: &Env, account: &Address, args: &Vec<Val>) {
    let from: Address = arg(e, args, 0);
    let to: MuxedAddress = arg(e, args, 1);
    let amount: i128 = arg(e, args, 2);
    if args.len() != 3 || &from != account || amount <= 0 {
        panic_with_error!(e, Error::NotAllowed);
    }
    let allowance: Allowance = e
        .storage()
        .persistent()
        .get(&DataKey::Armed(account.clone()))
        .unwrap_or_else(|| panic_with_error!(e, Error::NotArmed));

    // The order matters only for which error a bad payment reports.
    if used(e, account, &allowance.request_id) {
        panic_with_error!(e, Error::AlreadyUsed);
    }
    if e.ledger().timestamp() > allowance.deadline {
        panic_with_error!(e, Error::PastDeadline);
    }
    // Anchors tell payers to add a memo, which a contract account sends as a
    // muxed ID on the anchor's address.
    if to.address() != allowance.anchor {
        panic_with_error!(e, Error::AnchorNotAllowed);
    }
    if amount > allowance.amount {
        panic_with_error!(e, Error::OverLimit);
    }

    set(
        e,
        &DataKey::Used(account.clone(), allowance.request_id.clone()),
        &true,
    );
    CashoutPaid {
        account: account.clone(),
        request_id: allowance.request_id,
        to,
        amount,
    }
    .publish(e);
}

fn arg<T: TryFromVal<Env, Val>>(e: &Env, args: &Vec<Val>, i: u32) -> T {
    args.get(i)
        .and_then(|v| T::try_from_val(e, &v).ok())
        .unwrap_or_else(|| panic_with_error!(e, Error::NotAllowed))
}

fn params(e: &Env, account: &Address) -> CashoutParams {
    e.storage()
        .persistent()
        .get(&DataKey::Params(account.clone()))
        .unwrap_or_else(|| panic_with_error!(e, Error::NotInstalled))
}

fn used(e: &Env, account: &Address, id: &BytesN<32>) -> bool {
    e.storage()
        .persistent()
        .has(&DataKey::Used(account.clone(), id.clone()))
}

fn set<V: IntoVal<Env, Val>>(e: &Env, key: &DataKey, value: &V) {
    e.storage().persistent().set(key, value);
    e.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
}
