#![forbid(unsafe_code)]
//! Pure wait projection for the first line slice.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Wait {
    pub id: u64,
    pub end: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WaitState {
    Live,
    Expired,
}

/// The only clock in this crate is the event time passed by the caller.
pub fn state(wait: Wait, now: u64) -> WaitState {
    if now > wait.end {
        WaitState::Expired
    } else {
        WaitState::Live
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expiry_is_monotone_over_sampled_events() {
        for end in [0, 1, 2, 10, u64::MAX - 1] {
            let wait = Wait { id: 7, end };
            for now in [0, 1, 2, 10, 11, u64::MAX - 1, u64::MAX] {
                let expected = if now > end {
                    WaitState::Expired
                } else {
                    WaitState::Live
                };
                assert_eq!(state(wait, now), expected, "end={end} now={now}");
            }
        }
    }
}
