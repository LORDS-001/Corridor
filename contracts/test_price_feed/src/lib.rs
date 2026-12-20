//! TEST ONLY. A SEP-40 price feed whose prices are typed in by its admin.
//!
//! It stands in on testnet for coins that lack a second live oracle, and lets
//! the attack lab stage depegs, stale prices and disagreeing oracles. It must
//! never be configured as a feed on mainnet.
#![no_std]

use corridor_interfaces::{Sep40Asset, Sep40Price};
use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, String, Symbol};

const DAY_LEDGERS: u32 = 17_280;

#[contracttype]
enum DataKey {
    Admin,
    Price(Symbol),
}

#[contract]
pub struct TestPriceFeed;

#[contractimpl]
impl TestPriceFeed {
    pub fn __constructor(env: Env, admin: Address) {
        let s = env.storage().instance();
        s.set(&DataKey::Admin, &admin);
        s.extend_ttl(7 * DAY_LEDGERS, 30 * DAY_LEDGERS);
    }

    /// Sets a price with 14 decimals, as of `timestamp` in Unix seconds.
    pub fn set_price(env: Env, symbol: Symbol, price: i128, timestamp: u64) {
        let s = env.storage().instance();
        s.get::<_, Address>(&DataKey::Admin).unwrap().require_auth();
        s.set(&DataKey::Price(symbol), &Sep40Price { price, timestamp });
    }

    pub fn lastprice(env: Env, asset: Sep40Asset) -> Option<Sep40Price> {
        match asset {
            Sep40Asset::Other(symbol) => env.storage().instance().get(&DataKey::Price(symbol)),
            Sep40Asset::Stellar(_) => None,
        }
    }

    pub fn decimals(_env: Env) -> u32 {
        14
    }

    pub fn description(env: Env) -> String {
        String::from_str(&env, "Corridor TEST price feed: prices are set by hand")
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{symbol_short, testutils::Address as _};

    fn setup() -> (Env, Address, TestPriceFeedClient<'static>) {
        let env = Env::default();
        let admin = Address::generate(&env);
        let id = env.register(TestPriceFeed, (&admin,));
        let client = TestPriceFeedClient::new(&env, &id);
        (env, admin, client)
    }

    #[test]
    fn serves_the_price_it_was_given() {
        let (env, admin, feed) = setup();
        env.mock_all_auths();
        let asset = Sep40Asset::Other(symbol_short!("USDX"));
        assert_eq!(feed.lastprice(&asset), None);
        feed.set_price(&symbol_short!("USDX"), &95, &7);
        assert_eq!(env.auths()[0].0, admin);
        let expected = Sep40Price {
            price: 95,
            timestamp: 7,
        };
        assert_eq!(feed.lastprice(&asset), Some(expected));
        assert_eq!(feed.lastprice(&Sep40Asset::Stellar(admin)), None);
    }

    #[test]
    fn only_the_admin_sets_prices() {
        let (_env, _admin, feed) = setup();
        assert!(feed.try_set_price(&symbol_short!("USDX"), &1, &1).is_err());
    }
}
