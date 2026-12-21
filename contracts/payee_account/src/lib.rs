//! A payee's smart account (OpenZeppelin smart accounts).
//!
//! Two context rules: the payee's own signers can do anything, and Corridor's
//! cash-out key can do only what its policies allow (see `cashout_policy`).
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractimpl,
    crypto::Hash,
    Address, BytesN, Env, Map, String, Symbol, Val, Vec,
};
// The trait macros below refer to these names.
use stellar_accounts::smart_account::{
    self, AuthDigestPreimage, AuthPayload, ContextRule, ContextRuleType, ExecutionEntryPoint,
    Signer, SmartAccount, SmartAccountError,
};

#[contract]
pub struct PayeeAccount;

#[contractimpl]
impl PayeeAccount {
    /// `owner` signers get rule 0, unrestricted. `cashout` signers get rule 1,
    /// limited by `policies` (policy address to its install parameters).
    pub fn __constructor(
        e: &Env,
        owner: Vec<Signer>,
        cashout: Vec<Signer>,
        policies: Map<Address, Val>,
    ) {
        let rule = |name: &str, signers: &Vec<Signer>, policies: &Map<Address, Val>| {
            smart_account::add_context_rule(
                e,
                &ContextRuleType::Default,
                &String::from_str(e, name),
                None,
                signers,
                policies,
            )
        };
        rule("owner", &owner, &Map::new(e));
        rule("cashout", &cashout, &policies);
    }
}

#[contractimpl]
impl CustomAccountInterface for PayeeAccount {
    type Error = SmartAccountError;
    type Signature = AuthPayload;

    fn __check_auth(
        e: Env,
        signature_payload: Hash<32>,
        signatures: AuthPayload,
        auth_contexts: Vec<Context>,
    ) -> Result<(), Self::Error> {
        smart_account::do_check_auth(&e, &signature_payload, &signatures, &auth_contexts)
    }
}

#[contractimpl(contracttrait)]
impl SmartAccount for PayeeAccount {}

#[contractimpl(contracttrait)]
impl ExecutionEntryPoint for PayeeAccount {}
