//! OS keychain secret storage (macOS Keychain / Windows Credential Manager).
//!
//! Secrets are never written to SQLite, app data files or logs. The service
//! name is fixed to the bundle identifier and callers address entries by a
//! short account string (for example `tts.openrouter.apiKey`).

pub const SERVICE: &str = "com.goosh.app";
const MAX_ACCOUNT_LEN: usize = 128;

pub fn validate_account(account: &str) -> Result<(), String> {
    if account.is_empty() {
        return Err("Keychain account name must not be empty.".to_string());
    }
    if account.len() > MAX_ACCOUNT_LEN {
        return Err("Keychain account name is too long.".to_string());
    }
    if !account
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_' | ':'))
    {
        return Err("Keychain account name contains unsupported characters.".to_string());
    }
    Ok(())
}

fn entry(account: &str) -> Result<keyring::Entry, String> {
    validate_account(account)?;
    keyring::Entry::new(SERVICE, account).map_err(|e| format!("Keychain error: {e}"))
}

pub fn set_secret(account: &str, secret: &str) -> Result<(), String> {
    if secret.len() > 16 * 1024 {
        return Err("Secret is too large for the OS keychain.".to_string());
    }
    entry(account)?
        .set_password(secret)
        .map_err(|e| format!("Could not save secret to the OS keychain: {e}"))
}

pub fn get_secret(account: &str) -> Result<Option<String>, String> {
    match entry(account)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("Could not read secret from the OS keychain: {e}")),
    }
}

pub fn delete_secret(account: &str) -> Result<(), String> {
    match entry(account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("Could not delete secret from the OS keychain: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_account_names() {
        assert!(validate_account("tts.openrouter.apiKey").is_ok());
        assert!(validate_account("goosh.supabase.auth").is_ok());
        assert!(validate_account("").is_err());
        assert!(validate_account("has space").is_err());
        assert!(validate_account("line\nbreak").is_err());
        assert!(validate_account(&"a".repeat(MAX_ACCOUNT_LEN + 1)).is_err());
        assert!(validate_account(&"a".repeat(MAX_ACCOUNT_LEN)).is_ok());
    }

    #[test]
    fn rejects_oversized_secrets() {
        let oversized = "x".repeat(16 * 1024 + 1);
        assert!(set_secret("test.oversized", &oversized).is_err());
    }

    /// Touches the real OS keychain; run explicitly with
    /// `cargo test -p goosh-desktop keychain_roundtrip -- --ignored`.
    #[test]
    #[ignore]
    fn keychain_roundtrip_real() {
        let account = format!("test.roundtrip.{}", std::process::id());
        set_secret(&account, "goosh-secret-value").unwrap();
        assert_eq!(
            get_secret(&account).unwrap().as_deref(),
            Some("goosh-secret-value")
        );
        set_secret(&account, "updated").unwrap();
        assert_eq!(get_secret(&account).unwrap().as_deref(), Some("updated"));
        delete_secret(&account).unwrap();
        assert_eq!(get_secret(&account).unwrap(), None);
        delete_secret(&account).unwrap();
    }
}
