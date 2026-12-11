// SPDX-License-Identifier: MPL-2.0
//! Finding someone by address (ADR-0290): `name@domain`, where the domain answers `https://<domain>/.well-known/om`
//! and the named directory (a Home) holds the address's signed ContactDescriptor under an id derived from the address.
//!
//! This module is pure: it normalizes and checks addresses, derives the descriptor id, reads the well-known document and
//! compares confusable skeletons. Nothing here touches the network or the profile state.
//!
//! The rules come from IDENTIFIER_SPOOFING_AND_DISPLAY (UTS #39 at discovery surfaces, without banning other scripts) and
//! DISCOVERY_FABRIC sections 4 and 5 (no bare global name; the domain is authoritative for its own namespace only).

use crate::crypto::cbor::{self, V};
use crate::crypto::sig::ds_hash;
use serde::Serialize;
use std::collections::BTreeMap;
use unicode_normalization::UnicodeNormalization;
use unicode_security::{
    GeneralSecurityProfile, RestrictionLevel, RestrictionLevelDetection,
    general_security_profile::IdentifierType,
};

/// The path a domain serves to say where its names are kept.
pub const WELL_KNOWN_PATH: &str = "/.well-known/om";
/// The largest well-known document read. A domain with more names delegates them in groups (one directory each).
pub const MAX_WELL_KNOWN_BYTES: usize = 8 * 1024;
/// Most names a well-known document may list individually.
pub const MAX_WELL_KNOWN_NAMES: usize = 256;
/// The longest name, in characters after normalization.
pub const MAX_NAME_CHARS: usize = 32;
/// The longest name, in UTF-8 bytes after normalization (bounds the descriptor field and the id input).
pub const MAX_NAME_BYTES: usize = 96;
/// Domain-separation label for the descriptor id of an address (registry `om-domain-separation`, DS-HASH).
pub const LBL_ALIAS_ID: &str = "OM-ALIAS-ID-HASH-v1";

/// A checked address in canonical form: the name normalized and lower-cased, the domain in ASCII (A-labels).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
pub struct Address {
    pub name: String,
    pub domain: String,
}

/// Why an address was refused. Each one is something the person can fix by retyping.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AddressError {
    /// Nothing was typed.
    Empty,
    /// No `@domain` part: OM has no global bare names (DISCOVERY_FABRIC section 4).
    NoDomain,
    /// The name is longer than [`MAX_NAME_CHARS`].
    NameTooLong,
    /// The name holds a character outside the UTS #39 recommended identifier set and `.`, `_`, `-`.
    NameCharacter,
    /// The name starts or ends with `.`, `_` or `-`, or has two of them in a row.
    NameShape,
    /// The name mixes scripts beyond UTS #39 "highly restrictive" (for example Latin with Cyrillic).
    MixedScript,
    /// The domain is not a host name: letters, digits and hyphens in dot-separated labels, at least two labels.
    DomainShape,
    /// The domain has characters outside ASCII. The app turns an internationalized domain into its `xn--` form first.
    DomainNotAscii,
}

impl Address {
    /// `name@domain`, the form people type and see.
    pub fn canonical(&self) -> String {
        format!("{}@{}", self.name, self.domain)
    }

    /// The id the address's descriptor is published under at its directory.
    pub fn alias_id(&self) -> [u8; 16] {
        alias_id(&self.domain, &self.name)
    }

    /// The UTS #39 skeleton of the whole address, for "looks like" warnings. Two addresses that people could mistake for
    /// each other have the same skeleton; equal skeletons say nothing about who holds either address.
    pub fn skeleton(&self) -> String {
        let name: String = unicode_security::skeleton(&self.name).collect();
        let domain: String = unicode_security::skeleton(&self.domain).collect();
        format!("{name}@{domain}")
    }
}

/// Read an address as a person typed it: surrounding spaces and one leading `@` are dropped, the last `@` splits name from
/// domain.
pub fn parse_address(input: &str) -> Result<Address, AddressError> {
    let s = input.trim();
    let s = s.strip_prefix('@').unwrap_or(s);
    if s.is_empty() {
        return Err(AddressError::Empty);
    }
    let Some((name, domain)) = s.rsplit_once('@') else {
        return Err(AddressError::NoDomain);
    };
    if domain.trim().is_empty() {
        return Err(AddressError::NoDomain);
    }
    Ok(Address {
        name: normalize_name(name)?,
        domain: normalize_domain(domain)?,
    })
}

const SEPARATORS: [char; 3] = ['.', '_', '-'];

/// Normalize a name: NFKC, lower case, NFKC again (so the result is stable under a second pass), then the checks.
pub fn normalize_name(raw: &str) -> Result<String, AddressError> {
    let n: String = raw.trim().nfkc().collect::<String>().to_lowercase();
    let n: String = n.nfkc().collect();
    if n.is_empty() {
        return Err(AddressError::Empty);
    }
    if n.chars().count() > MAX_NAME_CHARS || n.len() > MAX_NAME_BYTES {
        return Err(AddressError::NameTooLong);
    }
    // Letters, marks and digits of the scripts UTS #39 recommends for identifiers, plus three ASCII separators. This keeps
    // every living script and leaves out symbols, punctuation, invisible joiners and historic scripts.
    if !n.chars().all(|c| {
        SEPARATORS.contains(&c) || c.identifier_type() == Some(IdentifierType::Recommended)
    }) {
        return Err(AddressError::NameCharacter);
    }
    let first = n.chars().next().unwrap_or('.');
    let last = n.chars().last().unwrap_or('.');
    if SEPARATORS.contains(&first)
        || SEPARATORS.contains(&last)
        || n.chars()
            .zip(n.chars().skip(1))
            .any(|(a, b)| SEPARATORS.contains(&a) && SEPARATORS.contains(&b))
    {
        return Err(AddressError::NameShape);
    }
    // One script, or one of the usual combinations (Latin with Han and kana, and so on): never Latin with Cyrillic or Greek.
    if !n
        .as_str()
        .check_restriction_level(RestrictionLevel::HighlyRestrictive)
    {
        return Err(AddressError::MixedScript);
    }
    Ok(n)
}

/// Normalize a domain: ASCII only (an internationalized domain arrives as its `xn--` A-labels), lower case, no trailing
/// dot, two or more labels of letters, digits and inner hyphens, and a last label that is not all digits (no IP address).
pub fn normalize_domain(raw: &str) -> Result<String, AddressError> {
    let d = raw.trim();
    let d = d.strip_suffix('.').unwrap_or(d);
    if !d.is_ascii() {
        return Err(AddressError::DomainNotAscii);
    }
    let d = d.to_ascii_lowercase();
    if d.is_empty() || d.len() > 253 {
        return Err(AddressError::DomainShape);
    }
    let labels: Vec<&str> = d.split('.').collect();
    if labels.len() < 2 {
        return Err(AddressError::DomainShape);
    }
    for l in &labels {
        if l.is_empty()
            || l.len() > 63
            || l.starts_with('-')
            || l.ends_with('-')
            || !l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(AddressError::DomainShape);
        }
    }
    if labels
        .last()
        .is_some_and(|l| l.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err(AddressError::DomainShape);
    }
    Ok(d)
}

/// `DS-HASH("OM-ALIAS-ID-HASH-v1", OM-CBOR [domain, name])[0..16]`, over the canonical forms. The id is public by
/// design: anyone who knows the address can compute it, so it locates the descriptor and grants nothing.
pub fn alias_id(domain: &str, name: &str) -> [u8; 16] {
    let body = cbor::encode(&V::A(vec![V::T(domain.into()), V::T(name.into())]));
    let d = ds_hash(LBL_ALIAS_ID, &body);
    let mut out = [0u8; 16];
    out.copy_from_slice(&d[..16]);
    out
}

/// The well-known document: where the domain's names are kept.
///
/// ```json
/// {"om_discovery": 1, "directory": "https://home.example.org", "names": {"alice": "https://alice-home.example.net"}}
/// ```
///
/// `directory` holds every name not listed under `names`; either may be absent, but not both.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WellKnown {
    pub directory: Option<String>,
    pub names: BTreeMap<String, String>,
}

/// Why a well-known document was not used.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WellKnownError {
    /// Over [`MAX_WELL_KNOWN_BYTES`] or over [`MAX_WELL_KNOWN_NAMES`] names.
    TooLarge,
    /// Not a JSON object with `"om_discovery": 1`.
    NotOm,
    /// A directory is not an `https://host[:port]` origin.
    BadDirectory,
    /// A listed name is not in canonical form.
    BadName,
    /// Neither `directory` nor `names`.
    Empty,
}

impl WellKnown {
    /// The directory that holds this name, if the domain names one.
    pub fn directory_for(&self, name: &str) -> Option<&str> {
        self.names
            .get(name)
            .or(self.directory.as_ref())
            .map(String::as_str)
    }
}

/// Read a well-known document. Unknown members are ignored, so a later version can add some; a different
/// `om_discovery` number is refused, because its meaning is unknown.
pub fn parse_well_known(bytes: &[u8]) -> Result<WellKnown, WellKnownError> {
    if bytes.len() > MAX_WELL_KNOWN_BYTES {
        return Err(WellKnownError::TooLarge);
    }
    let v: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| WellKnownError::NotOm)?;
    let obj = v.as_object().ok_or(WellKnownError::NotOm)?;
    if obj.get("om_discovery").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err(WellKnownError::NotOm);
    }
    let directory = match obj.get("directory") {
        None | Some(serde_json::Value::Null) => None,
        Some(d) => Some(
            d.as_str()
                .and_then(check_directory)
                .ok_or(WellKnownError::BadDirectory)?,
        ),
    };
    let mut names = BTreeMap::new();
    if let Some(n) = obj.get("names") {
        let n = n.as_object().ok_or(WellKnownError::NotOm)?;
        if n.len() > MAX_WELL_KNOWN_NAMES {
            return Err(WellKnownError::TooLarge);
        }
        for (k, d) in n {
            // A listed name must already be canonical, so one document cannot list two spellings of one name.
            if normalize_name(k).ok().as_deref() != Some(k.as_str()) {
                return Err(WellKnownError::BadName);
            }
            let d = d
                .as_str()
                .and_then(check_directory)
                .ok_or(WellKnownError::BadDirectory)?;
            names.insert(k.clone(), d);
        }
    }
    if directory.is_none() && names.is_empty() {
        return Err(WellKnownError::Empty);
    }
    Ok(WellKnown { directory, names })
}

/// An https origin with a host name (no address literal, user, path, query or fragment), answered without a trailing
/// slash. The provider adapter applies its own reachability rules on top.
pub fn check_directory(s: &str) -> Option<String> {
    let rest = s.strip_prefix("https://")?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    if rest.is_empty() || rest.len() > 260 {
        return None;
    }
    let (host, port) = match rest.rsplit_once(':') {
        Some((h, p)) => {
            if p.is_empty() || p.len() > 5 || !p.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let n: u32 = p.parse().ok()?;
            if n == 0 || n > 65535 {
                return None;
            }
            (h, Some(n))
        }
        None => (rest, None),
    };
    // normalize_domain refuses '/', '?', '#', '@', '[' and every other character a host name cannot hold.
    let host = normalize_domain(host).ok()?;
    Some(match port {
        Some(p) => format!("https://{host}:{p}"),
        None => format!("https://{host}"),
    })
}

/// The address among `known` that a person could mistake for `found`: same skeleton, different address.
pub fn looks_like<'a>(
    found: &Address,
    known: impl IntoIterator<Item = &'a Address>,
) -> Option<&'a Address> {
    let s = found.skeleton();
    known.into_iter().find(|k| *k != found && k.skeleton() == s)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALICE_ID: &str = "2f9b9b452a64a93e858ee96887d54860";

    fn a(s: &str) -> Result<Address, AddressError> {
        parse_address(s)
    }

    #[test]
    fn addresses_normalize() {
        let x = a("  @Alice@Example.ORG. ").unwrap();
        assert_eq!(x.canonical(), "alice@example.org");
        // Full-width letters fold by NFKC; a decomposed accent composes.
        assert_eq!(a("ＡＬＩＣＥ@example.org").unwrap().name, "alice");
        assert_eq!(a("jose\u{301}@example.org").unwrap().name, "jos\u{e9}");
        // Other scripts are names like any other.
        assert_eq!(a("Ελένη@example.org").unwrap().name, "ελένη");
        assert_eq!(a("ماجد@example.org").unwrap().name, "ماجد");
        assert_eq!(a("राहुल@example.org").unwrap().name, "राहुल");
        assert_eq!(a("山田_taro@example.jp").unwrap().name, "山田_taro");
        // Normalizing twice changes nothing.
        for s in ["İstanbul", "Straße", "ǅemal", "ﬁona"] {
            let n = normalize_name(s).unwrap();
            assert_eq!(normalize_name(&n).unwrap(), n, "{s}");
        }
    }

    #[test]
    fn addresses_refused() {
        assert_eq!(a(""), Err(AddressError::Empty));
        assert_eq!(a("alice"), Err(AddressError::NoDomain));
        assert_eq!(a("alice@"), Err(AddressError::NoDomain));
        assert_eq!(a("@"), Err(AddressError::Empty));
        assert_eq!(
            a(&format!("{}@example.org", "a".repeat(33))),
            Err(AddressError::NameTooLong)
        );
        assert_eq!(a("al ice@example.org"), Err(AddressError::NameCharacter));
        assert_eq!(
            a("al\u{200d}ice@example.org"),
            Err(AddressError::NameCharacter)
        );
        assert_eq!(a("ali😀@example.org"), Err(AddressError::NameCharacter));
        assert_eq!(a(".alice@example.org"), Err(AddressError::NameShape));
        assert_eq!(a("alice-@example.org"), Err(AddressError::NameShape));
        assert_eq!(a("al..ice@example.org"), Err(AddressError::NameShape));
        // Latin "a" with Cyrillic "е": the classic look-alike.
        assert_eq!(a("al\u{435}x@example.org"), Err(AddressError::MixedScript));
        assert_eq!(a("alice@localhost"), Err(AddressError::DomainShape));
        assert_eq!(a("alice@10.0.0.1"), Err(AddressError::DomainShape));
        assert_eq!(a("alice@-x.org"), Err(AddressError::DomainShape));
        assert_eq!(a("alice@ex_ample.org"), Err(AddressError::DomainShape));
        assert_eq!(a("alice@exämple.org"), Err(AddressError::DomainNotAscii));
        assert!(a("alice@xn--exmple-cua.org").is_ok());
    }

    #[test]
    fn alias_ids_bind_both_parts() {
        let x = a("alice@example.org").unwrap();
        assert_eq!(x.alias_id(), alias_id("example.org", "alice"));
        assert_ne!(
            alias_id("example.org", "alice"),
            alias_id("example.org", "alicf")
        );
        assert_ne!(
            alias_id("example.org", "alice"),
            alias_id("example.net", "alice")
        );
        // The CBOR framing keeps the two parts apart.
        assert_ne!(alias_id("b.c", "a"), alias_id("b", "c.a"));
        // A fixed vector, so another implementation can check its derivation.
        assert_eq!(
            crate::crypto::hex(&alias_id("example.org", "alice")),
            ALICE_ID
        );
        assert_eq!(a("ALICE@EXAMPLE.ORG").unwrap().alias_id(), x.alias_id());
    }

    #[test]
    fn well_known_documents() {
        let w = parse_well_known(
            br#"{"om_discovery":1,"directory":"https://Home.Example.org/","extra":true}"#,
        )
        .unwrap();
        assert_eq!(w.directory_for("anyone"), Some("https://home.example.org"));
        let w = parse_well_known(
            br#"{"om_discovery":1,"names":{"alice":"https://a.example.net:8443"}}"#,
        )
        .unwrap();
        assert_eq!(w.directory_for("alice"), Some("https://a.example.net:8443"));
        assert_eq!(w.directory_for("bob"), None);
        for (doc, e) in [
            (
                &br#"{"om_discovery":2,"directory":"https://x.org"}"#[..],
                WellKnownError::NotOm,
            ),
            (br#"[1]"#, WellKnownError::NotOm),
            (br#"{"om_discovery":1}"#, WellKnownError::Empty),
            (
                br#"{"om_discovery":1,"directory":"http://x.org"}"#,
                WellKnownError::BadDirectory,
            ),
            (
                br#"{"om_discovery":1,"directory":"https://x.org/path"}"#,
                WellKnownError::BadDirectory,
            ),
            (
                br#"{"om_discovery":1,"directory":"https://u@x.org"}"#,
                WellKnownError::BadDirectory,
            ),
            (
                br#"{"om_discovery":1,"directory":"https://127.0.0.1"}"#,
                WellKnownError::BadDirectory,
            ),
            (
                br#"{"om_discovery":1,"directory":"https://x.org:0"}"#,
                WellKnownError::BadDirectory,
            ),
            (
                br#"{"om_discovery":1,"names":{"Alice":"https://x.org"}}"#,
                WellKnownError::BadName,
            ),
        ] {
            assert_eq!(
                parse_well_known(doc),
                Err(e),
                "{}",
                String::from_utf8_lossy(doc)
            );
        }
        let big = vec![b' '; MAX_WELL_KNOWN_BYTES + 1];
        assert_eq!(parse_well_known(&big), Err(WellKnownError::TooLarge));
    }

    #[test]
    fn look_alikes_are_found() {
        let known = [
            a("paypal@example.com").unwrap(),
            a("bob@example.com").unwrap(),
        ];
        // "rn" reads as "m"; digit 1 as "l".
        let found = a("paypa1@example.com").unwrap();
        assert_eq!(
            looks_like(&found, &known)
                .map(Address::canonical)
                .as_deref(),
            Some("paypal@example.com")
        );
        assert_eq!(looks_like(&known[1], &known), None);
        assert_eq!(looks_like(&a("carol@example.com").unwrap(), &known), None);
    }
}
