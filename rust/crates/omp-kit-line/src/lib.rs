#![forbid(unsafe_code)]
//! Store and reader ground for the first line slice.

use std::path::Path;

use rusqlite::{Connection, Error, Result};

pub const RUSQLITE_VERSION: &str = "0.44.0";

/// Open the one store and refuse if WAL, FULL synchronous, or fullfsync did not stick.
pub fn open(path: &Path) -> Result<Connection> {
    let conn = Connection::open(path)?;
    let journal: String = conn.query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))?;
    if !journal.eq_ignore_ascii_case("wal") {
        return Err(Error::InvalidQuery);
    }
    conn.execute_batch("PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;")?;
    let synchronous: i64 = conn.query_row("PRAGMA synchronous", [], |row| row.get(0))?;
    let fullfsync: i64 = conn.query_row("PRAGMA fullfsync", [], |row| row.get(0))?;
    if synchronous != 2 || fullfsync != 1 {
        return Err(Error::InvalidQuery);
    }
    Ok(conn)
}

pub fn info() -> String {
    format!("rusqlite {RUSQLITE_VERSION} sqlite {}", rusqlite::version())
}

#[cfg(test)]
mod tests {
    use std::fs::remove_file;
    use std::process;
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;

    #[test]
    fn journal_mode_synchronous_fullfsync_round_trip() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("omp-kit-line-{}-{nanos}.sqlite", process::id()));
        let conn = open(&path).expect("open store");
        let journal: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("journal_mode");
        let synchronous: i64 = conn
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .expect("synchronous");
        let fullfsync: i64 = conn
            .query_row("PRAGMA fullfsync", [], |row| row.get(0))
            .expect("fullfsync");
        assert_eq!(journal.to_ascii_lowercase(), "wal");
        assert_eq!(synchronous, 2);
        assert_eq!(fullfsync, 1);
        drop(conn);
        let _ = remove_file(path);
    }
}
