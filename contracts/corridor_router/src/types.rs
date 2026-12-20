use soroban_sdk::{contracterror, contractevent, contracttype, Address, BytesN, Symbol};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    Paused = 1,
    InvalidInput = 2,
    BadExpiry = 3,
    UnknownRequest = 4,
    RequestExpired = 5,
    NotExpired = 6,
    NotOpen = 7,
    AssetNotAllowed = 8,
    InsufficientPayment = 9,
    SlippageExceeded = 10,
    MessageUsed = 11,
    WrongRecipient = 12,
    BadStatus = 13,
    /// The CCTP message or its Corridor hook data is malformed.
    InvalidMessage = 14,
    /// A CCTP refund was asked for, but the message can still settle.
    StillPayable = 15,
    /// The price guard failed without one of its own error codes.
    GuardFailed = 16,

    // Raised by price_guard and passed through unchanged.
    PegBroken = 101,
    StaleOracle = 102,
    QuorumFailed = 103,
    RateDeviation = 104,
    FeedNotConfigured = 105,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Open = 0,
    Paid = 1,
    CashedOut = 2,
    Held = 3,
    Expired = 4,
    Cancelled = 5,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequestInput {
    pub fiat_code: Symbol,
    pub fiat_amount: i128,
    pub fiat_floor: i128,
    pub usdc_required: i128,
    pub anchor: Address,
    pub quote_hash: BytesN<32>,
    pub quote_expires: u64,
    pub request_expires: u64,
    pub max_slippage_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaymentRequest {
    pub id: BytesN<32>,
    pub payee: Address,
    pub fiat_code: Symbol,
    pub fiat_amount: i128,
    pub fiat_floor: i128,
    pub usdc_required: i128,
    pub anchor: Address,
    pub quote_hash: BytesN<32>,
    pub quote_expires: u64,
    pub request_expires: u64,
    pub max_slippage_bps: u32,
    pub status: Status,
    pub paid_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Receipt {
    pub request_id: BytesN<32>,
    /// Who paid. For CCTP payments this is the Stellar refund address.
    pub payer: Address,
    pub asset_in: Address,
    pub amount_in: i128,
    pub usdc_out: i128,
    pub refund: i128,
    /// CCTP domain the payment came from; 27 is Stellar itself.
    pub source_domain: u32,
    pub ledger: u32,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    Usdc,
    Guard,
    Transmitter,
    Paused,
    Nonce,
    Adapter(Address),
    Request(BytesN<32>),
    Receipt(BytesN<32>),
    /// Keyed by the CCTP message nonce.
    CctpUsed(BytesN<32>),
}

#[contractevent]
pub struct Created {
    #[topic]
    pub id: BytesN<32>,
    #[topic]
    pub payee: Address,
    pub usdc_required: i128,
}

#[contractevent]
pub struct Paid {
    #[topic]
    pub id: BytesN<32>,
    pub receipt: Receipt,
}

#[contractevent]
pub struct Cashout {
    #[topic]
    pub id: BytesN<32>,
    pub anchor_tx: BytesN<32>,
}

#[contractevent]
pub struct Held {
    #[topic]
    pub id: BytesN<32>,
}

#[contractevent]
pub struct Expired {
    #[topic]
    pub id: BytesN<32>,
}

#[contractevent]
pub struct Cancelled {
    #[topic]
    pub id: BytesN<32>,
}

/// A CCTP payment that could not settle was returned on Stellar.
#[contractevent]
pub struct Refunded {
    #[topic]
    pub id: BytesN<32>,
    pub to: Address,
    pub amount: i128,
}

#[contractevent]
pub struct PausedSet {
    pub paused: bool,
}

#[contractevent]
pub struct AdapterSet {
    #[topic]
    pub asset: Address,
    pub adapter: Address,
}
