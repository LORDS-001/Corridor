//! Swaps through Soroswap's router on behalf of the Corridor router.
//!
//! The adapter holds nothing between calls: the caller sends it the input in
//! the same transaction, and it passes on whatever the pool pays out.
#![no_std]

use soroban_sdk::{
    auth::{ContractContext, InvokerContractAuthEntry, SubContractInvocation},
    contract, contractclient, contractimpl, symbol_short,
    token::TokenClient,
    vec, Address, Env, IntoVal, Vec,
};

#[cfg(test)]
mod test;

const DAY_LEDGERS: u32 = 17_280;

/// The parts of Soroswap's router this adapter calls.
#[contractclient(name = "SoroswapClient")]
pub trait Soroswap {
    fn router_pair_for(env: Env, token_a: Address, token_b: Address) -> Address;
    fn swap_exact_tokens_for_tokens(
        env: Env,
        amount_in: i128,
        amount_out_min: i128,
        path: Vec<Address>,
        to: Address,
        deadline: u64,
    ) -> Vec<i128>;
}

#[contract]
pub struct SoroswapAdapter;

#[contractimpl]
impl SoroswapAdapter {
    pub fn __constructor(env: Env, soroswap: Address) {
        let s = env.storage().instance();
        s.set(&symbol_short!("soroswap"), &soroswap);
        s.extend_ttl(7 * DAY_LEDGERS, 30 * DAY_LEDGERS);
    }

    /// Swaps `amount_in` of `token_in` already held by the adapter and sends
    /// the proceeds to `to`. The caller checks the amount it receives.
    pub fn swap_exact_in(
        env: Env,
        to: Address,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
    ) -> i128 {
        let me = env.current_contract_address();
        let soroswap: Address = env
            .storage()
            .instance()
            .get(&symbol_short!("soroswap"))
            .unwrap();
        let client = SoroswapClient::new(&env, &soroswap);
        let pair = client.router_pair_for(&token_in, &token_out);

        let out = TokenClient::new(&env, &token_out);
        let before = out.balance(&me);

        // Soroswap pulls the input from this contract. Authorize that one
        // transfer, to that one pool, for exactly this amount. This only covers
        // the very next call, so the swap must follow immediately.
        env.authorize_as_current_contract(vec![
            &env,
            InvokerContractAuthEntry::Contract(SubContractInvocation {
                context: ContractContext {
                    contract: token_in.clone(),
                    fn_name: symbol_short!("transfer"),
                    args: (me.clone(), pair, amount_in).into_val(&env),
                },
                sub_invocations: vec![&env],
            }),
        ]);
        client.swap_exact_tokens_for_tokens(
            &amount_in,
            &0,
            &vec![&env, token_in, token_out],
            &me,
            // Soroswap wants a deadline strictly after the current ledger.
            &(env.ledger().timestamp() + 1),
        );
        let received = out.balance(&me) - before;
        out.transfer(&me, &to, &received);
        received
    }
}
