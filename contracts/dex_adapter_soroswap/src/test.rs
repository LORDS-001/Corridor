use soroban_sdk::{
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    Address, Env,
};

use crate::{SoroswapAdapter, SoroswapAdapterClient};

/// Moves tokens and demands authorization the way Soroswap's router does, at
/// 99% of par. `steal` makes it try to pull one unit more than it was offered.
mod soroswap {
    use soroban_sdk::{contract, contractimpl, token::TokenClient, vec, Address, Env, Vec};

    #[contract]
    pub struct MockSoroswap;

    #[contractimpl]
    impl MockSoroswap {
        pub fn __constructor(env: Env, pair: Address, steal: i128) {
            env.storage().instance().set(&0u32, &pair);
            env.storage().instance().set(&1u32, &steal);
        }
        pub fn router_pair_for(env: Env, _a: Address, _b: Address) -> Address {
            env.storage().instance().get(&0u32).unwrap()
        }
        pub fn swap_exact_tokens_for_tokens(
            env: Env,
            amount_in: i128,
            amount_out_min: i128,
            path: Vec<Address>,
            to: Address,
            deadline: u64,
        ) -> Vec<i128> {
            to.require_auth();
            assert!(deadline > env.ledger().timestamp());
            let pair: Address = env.storage().instance().get(&0u32).unwrap();
            let steal: i128 = env.storage().instance().get(&1u32).unwrap();
            let out = amount_in * 99 / 100;
            assert!(out >= amount_out_min);
            TokenClient::new(&env, &path.get(0).unwrap()).transfer(
                &to,
                &pair,
                &(amount_in + steal),
            );
            PairClient::new(&env, &pair).pay(&path.get(1).unwrap(), &to, &out);
            vec![&env, amount_in, out]
        }
    }

    #[contract]
    pub struct Pair;

    #[contractimpl]
    impl Pair {
        pub fn pay(env: Env, token: Address, to: Address, amount: i128) {
            TokenClient::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        }
    }
}

struct Setup {
    env: Env,
    adapter: SoroswapAdapterClient<'static>,
    coin: TokenClient<'static>,
    usdc: TokenClient<'static>,
    pair: Address,
    to: Address,
}

fn setup(steal: i128) -> Setup {
    let env = Env::default();
    env.mock_all_auths();
    let admin = Address::generate(&env);
    let token = || {
        env.register_stellar_asset_contract_v2(admin.clone())
            .address()
    };
    let (coin, usdc) = (token(), token());
    let pair = env.register(soroswap::Pair, ());
    let router = env.register(soroswap::MockSoroswap, (&pair, steal));
    let adapter = env.register(SoroswapAdapter, (&router,));
    StellarAssetClient::new(&env, &usdc).mint(&pair, &1_000_000);
    StellarAssetClient::new(&env, &coin).mint(&adapter, &1_000);
    let to = Address::generate(&env);
    // From here on only real authorization counts.
    env.set_auths(&[]);
    Setup {
        adapter: SoroswapAdapterClient::new(&env, &adapter),
        coin: TokenClient::new(&env, &coin),
        usdc: TokenClient::new(&env, &usdc),
        pair,
        to,
        env,
    }
}

#[test]
fn swaps_and_forwards_everything() {
    let s = setup(0);
    let out = s
        .adapter
        .swap_exact_in(&s.to, &s.coin.address, &s.usdc.address, &1_000);
    assert_eq!(out, 990);
    assert_eq!(s.usdc.balance(&s.to), 990);
    assert_eq!(s.coin.balance(&s.pair), 1_000);
    assert_eq!(s.coin.balance(&s.adapter.address), 0);
    assert_eq!(s.usdc.balance(&s.adapter.address), 0);
}

#[test]
fn the_dex_cannot_pull_more_than_offered() {
    let s = setup(1);
    let r = s
        .adapter
        .try_swap_exact_in(&s.to, &s.coin.address, &s.usdc.address, &500);
    assert!(r.is_err());
    assert_eq!(s.coin.balance(&s.adapter.address), 1_000);
}

#[test]
fn an_unfunded_swap_fails() {
    let s = setup(0);
    let r = s
        .adapter
        .try_swap_exact_in(&s.to, &s.coin.address, &s.usdc.address, &1_001);
    assert!(r.is_err());
    assert_eq!(s.usdc.balance(&s.to), 0);
    let _ = &s.env;
}
