extern crate std;

use corridor_router::{CorridorRouter, CorridorRouterClient, RequestInput};
use soroban_sdk::{
    auth::{Context, ContractContext},
    symbol_short,
    testutils::{Address as _, EnvTestConfig, Ledger as _, MuxedAddress as _},
    token::StellarAssetClient,
    vec, Address, BytesN, Env, IntoVal, InvokeError, MuxedAddress, String, Symbol, Val, Vec,
};
use stellar_accounts::smart_account::{ContextRule, ContextRuleType, Signer};

use crate::*;

const ONE: i128 = 10_000_000;
const ASKED: i128 = 10 * ONE;

struct Setup {
    env: Env,
    policy: CashoutPolicyClient<'static>,
    router: CorridorRouterClient<'static>,
    usdc: Address,
    web_auth: Address,
    account: Address,
    anchor: Address,
    payer: Address,
}

fn setup() -> Setup {
    let env = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);

    let admin = Address::generate(&env);
    let usdc = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let unused = Address::generate(&env);
    let router = env.register(CorridorRouter, (&admin, &usdc, &unused, &unused));
    let payer = Address::generate(&env);
    StellarAssetClient::new(&env, &usdc).mint(&payer, &(1_000 * ONE));

    let s = Setup {
        policy: CashoutPolicyClient::new(&env, &env.register(CashoutPolicy, ())),
        router: CorridorRouterClient::new(&env, &router),
        usdc,
        web_auth: Address::generate(&env),
        account: Address::generate(&env),
        anchor: Address::generate(&env),
        payer,
        env,
    };
    let params = CashoutParams {
        router: s.router.address.clone(),
        usdc: s.usdc.clone(),
        web_auth: vec![&s.env, s.web_auth.clone()],
    };
    s.policy.install(&params, &s.rule(), &s.account);
    s
}

impl Setup {
    fn rule(&self) -> ContextRule {
        let e = &self.env;
        ContextRule {
            id: 1,
            context_type: ContextRuleType::Default,
            name: String::from_str(e, "cashout"),
            signers: self.signers(),
            signer_ids: vec![e, 0],
            policies: vec![e, self.policy.address.clone()],
            policy_ids: vec![e, 0],
            valid_until: None,
        }
    }
    fn signers(&self) -> Vec<Signer> {
        let key = BytesN::from_array(&self.env, &[9; 32]).into();
        vec![
            &self.env,
            Signer::External(Address::generate(&self.env), key),
        ]
    }

    /// A request to `payee` for 10 USDC, open until 5,000.
    fn request(&self, payee: &Address) -> BytesN<32> {
        let input = RequestInput {
            fiat_code: symbol_short!("USD"),
            fiat_amount: 857,
            fiat_floor: 848,
            usdc_required: ASKED,
            anchor: self.anchor.clone(),
            quote_hash: BytesN::from_array(&self.env, &[7; 32]),
            quote_expires: 2_000,
            request_expires: 5_000,
            max_slippage_bps: 50,
        };
        self.router.create_request(payee, &input)
    }
    fn paid_request(&self) -> BytesN<32> {
        let id = self.request(&self.account);
        self.router.pay(&self.payer, &id, &self.usdc, &ASKED, &0);
        id
    }

    fn call(&self, contract: &Address, fn_name: &str, args: Vec<Val>) -> Context {
        Context::Contract(ContractContext {
            contract: contract.clone(),
            fn_name: Symbol::new(&self.env, fn_name),
            args,
        })
    }
    fn transfer(&self, to: impl IntoVal<Env, Val>, amount: i128) -> Context {
        let args = vec![
            &self.env,
            self.account.into_val(&self.env),
            to.into_val(&self.env),
            amount.into_val(&self.env),
        ];
        self.call(&self.usdc, "transfer", args)
    }
    fn enforce_with(&self, context: Context, signers: Vec<Signer>) -> Option<Error> {
        let r = self
            .policy
            .try_enforce(&context, &signers, &self.rule(), &self.account);
        match r {
            Ok(Ok(())) => None,
            Err(Ok(e)) => Some(Error::try_from(e).expect("not a policy error")),
            other => panic!("unexpected result {other:?}"),
        }
    }
    fn enforce(&self, context: Context) -> Option<Error> {
        self.enforce_with(context, self.signers())
    }
    fn arm(&self, id: &BytesN<32>) -> Option<Error> {
        match self.policy.try_arm(&self.account, id) {
            Ok(Ok(())) => None,
            Err(Ok(e)) => Some(Error::try_from(e).expect("not a policy error")),
            Err(Err(InvokeError::Contract(code))) => panic!("router error {code}"),
            other => panic!("unexpected result {other:?}"),
        }
    }
}

// ---------- arming ----------

#[test]
fn arming_reads_the_request_from_the_router() {
    let s = setup();
    let id = s.paid_request();
    assert_eq!(s.arm(&id), None);
    let armed = s.policy.get_armed(&s.account).unwrap();
    assert_eq!(armed.request_id, id);
    assert_eq!(
        (armed.anchor, armed.amount, armed.deadline),
        (s.anchor, ASKED, 5_000)
    );
}

#[test]
fn only_the_payees_paid_requests_can_be_armed() {
    let s = setup();
    assert_eq!(s.arm(&s.request(&s.account)), Some(Error::NotPaid));
    let other = s.request(&Address::generate(&s.env));
    assert_eq!(s.arm(&other), Some(Error::NotPayee));
}

#[test]
fn a_held_request_can_be_armed() {
    let s = setup();
    let id = s.paid_request();
    s.router.mark_held(&id);
    assert_eq!(s.arm(&id), None);
}

#[test]
fn arming_after_the_deadline_fails() {
    let s = setup();
    let id = s.paid_request();
    s.env.ledger().set_timestamp(5_001);
    assert_eq!(s.arm(&id), Some(Error::PastDeadline));
}

// ---------- paying the anchor ----------

#[test]
fn pays_the_locked_anchor_once() {
    let s = setup();
    let id = s.paid_request();
    s.arm(&id);
    assert_eq!(s.enforce(s.transfer(&s.anchor, ASKED)), None);
    assert!(s.policy.is_used(&s.account, &id));
    // A15's sibling: the same allowance cannot be spent twice, or re-armed.
    assert_eq!(
        s.enforce(s.transfer(&s.anchor, ASKED)),
        Some(Error::AlreadyUsed)
    );
    assert_eq!(s.arm(&id), Some(Error::AlreadyUsed));
}

#[test]
fn pays_the_anchor_with_a_memo_and_less_than_the_limit() {
    let s = setup();
    s.arm(&s.paid_request());
    let muxed = MuxedAddress::new(s.anchor.clone(), 1_547_934_877_773_305_742);
    assert_eq!(s.enforce(s.transfer(muxed, ASKED - 1)), None);
}

/// A14
#[test]
fn another_anchor_is_refused() {
    let s = setup();
    s.arm(&s.paid_request());
    let elsewhere = Address::generate(&s.env);
    assert_eq!(
        s.enforce(s.transfer(&elsewhere, ASKED)),
        Some(Error::AnchorNotAllowed)
    );
    let muxed = MuxedAddress::new(elsewhere, 7);
    assert_eq!(
        s.enforce(s.transfer(muxed, ASKED)),
        Some(Error::AnchorNotAllowed)
    );
}

/// A15
#[test]
fn more_than_the_request_is_refused() {
    let s = setup();
    s.arm(&s.paid_request());
    assert_eq!(
        s.enforce(s.transfer(&s.anchor, ASKED + 1)),
        Some(Error::OverLimit)
    );
}

#[test]
fn paying_after_the_deadline_is_refused() {
    let s = setup();
    s.arm(&s.paid_request());
    s.env.ledger().set_timestamp(5_001);
    assert_eq!(
        s.enforce(s.transfer(&s.anchor, ASKED)),
        Some(Error::PastDeadline)
    );
}

#[test]
fn nothing_can_be_paid_without_arming() {
    let s = setup();
    s.paid_request();
    assert_eq!(
        s.enforce(s.transfer(&s.anchor, ASKED)),
        Some(Error::NotArmed)
    );
}

#[test]
fn odd_transfers_are_refused() {
    let s = setup();
    s.arm(&s.paid_request());
    for amount in [0, -1] {
        assert_eq!(
            s.enforce(s.transfer(&s.anchor, amount)),
            Some(Error::NotAllowed)
        );
    }
    let e = &s.env;
    let other_from = vec![
        e,
        s.payer.into_val(e),
        s.anchor.into_val(e),
        ASKED.into_val(e),
    ];
    let wrong = s.call(&s.usdc, "transfer", other_from);
    assert_eq!(s.enforce(wrong), Some(Error::NotAllowed));
    let garbled = s.call(&s.usdc, "transfer", vec![e, s.account.into_val(e)]);
    assert_eq!(s.enforce(garbled), Some(Error::NotAllowed));
    let no_signer = s.enforce_with(s.transfer(&s.anchor, ASKED), Vec::new(e));
    assert_eq!(no_signer, Some(Error::NotAllowed));
}

// ---------- everything else ----------

#[test]
fn a_request_is_marked_cashed_out_only_after_paying_its_anchor() {
    let s = setup();
    let id = s.paid_request();
    let e = &s.env;
    let mark = || {
        let args = vec![
            e,
            id.into_val(e),
            BytesN::from_array(e, &[1; 32]).into_val(e),
        ];
        s.call(&s.router.address, "mark_cashed_out", args)
    };
    assert_eq!(s.enforce(mark()), Some(Error::NotAllowed));
    s.arm(&id);
    s.enforce(s.transfer(&s.anchor, ASKED));
    assert_eq!(s.enforce(mark()), None);
}

#[test]
fn holding_and_signing_in_are_allowed() {
    let s = setup();
    let e = &s.env;
    let id = s.paid_request();
    assert_eq!(
        s.enforce(s.call(&s.router.address, "mark_held", vec![e, id.into_val(e)])),
        None
    );
    let verify = s.call(&s.web_auth, "web_auth_verify", Vec::new(e));
    assert_eq!(s.enforce(verify), None);
}

#[test]
fn every_other_call_is_refused() {
    let s = setup();
    let e = &s.env;
    let id = s.paid_request();
    let calls = [
        s.call(&s.router.address, "cancel", vec![e, id.into_val(e)]),
        s.call(&s.router.address, "create_request", Vec::new(e)),
        s.call(&s.usdc, "approve", Vec::new(e)),
        s.call(&s.web_auth, "upgrade", Vec::new(e)),
        s.call(&Address::generate(e), "transfer", Vec::new(e)),
        s.call(&s.policy.address, "uninstall", Vec::new(e)),
    ];
    for call in calls {
        assert_eq!(s.enforce(call), Some(Error::NotAllowed));
    }
}

#[test]
fn an_account_without_the_policy_is_refused() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    let r = s.policy.try_enforce(
        &s.transfer(&s.anchor, ASKED),
        &s.signers(),
        &s.rule(),
        &stranger,
    );
    assert_eq!(r.err().unwrap().ok().unwrap(), Error::NotInstalled.into());
    let installed = CashoutParams {
        router: s.router.address.clone(),
        usdc: s.usdc.clone(),
        web_auth: Vec::new(&s.env),
    };
    let again = s.policy.try_install(&installed, &s.rule(), &s.account);
    assert_eq!(
        again.err().unwrap().ok().unwrap(),
        Error::AlreadyInstalled.into()
    );
}
