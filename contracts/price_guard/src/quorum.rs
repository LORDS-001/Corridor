//! Turning several oracle readings into one price, or a reason not to trust them.

use crate::{Error, BPS};

pub const MAX_FEEDS: usize = 5;
/// Readings agree when they are within 1% of the median.
const AGREE_BPS: i128 = 100;

#[derive(Clone, Copy, Debug)]
pub enum Reading {
    Fresh(i128),
    Stale,
    Absent,
}

/// Fresh prices in ascending order, plus whether any feed was stale.
#[derive(Default)]
pub struct Readings {
    prices: [i128; MAX_FEEDS],
    len: usize,
    stale: bool,
}

impl Readings {
    pub fn push(&mut self, reading: Reading) {
        match reading {
            Reading::Fresh(price) => {
                let mut at = self.len;
                while at > 0 && self.prices[at - 1] > price {
                    self.prices[at] = self.prices[at - 1];
                    at -= 1;
                }
                self.prices[at] = price;
                self.len += 1;
            }
            Reading::Stale => self.stale = true,
            Reading::Absent => {}
        }
    }

    pub fn count(&self, matches: impl Fn(i128) -> bool) -> u32 {
        self.fresh().iter().filter(|p| matches(**p)).count() as u32
    }

    /// The median, if at least `min_agree` fresh readings are close to it.
    pub fn agree(&self, min_agree: u32) -> Result<i128, Error> {
        if (self.len as u32) < min_agree {
            return Err(if self.stale {
                Error::StaleOracle
            } else {
                Error::QuorumFailed
            });
        }
        let fresh = self.fresh();
        let mid = self.len / 2;
        let median = if self.len % 2 == 1 {
            fresh[mid]
        } else {
            fresh[mid - 1] + (fresh[mid] - fresh[mid - 1]) / 2
        };
        let close = |p: i128| (p - median).abs() <= median / BPS * AGREE_BPS;
        if self.count(close) < min_agree {
            return Err(Error::QuorumFailed);
        }
        Ok(median)
    }

    fn fresh(&self) -> &[i128] {
        &self.prices[..self.len]
    }
}
