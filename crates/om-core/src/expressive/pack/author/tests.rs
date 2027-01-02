// SPDX-License-Identifier: MPL-2.0

use super::*;
use rand_core::{OsRng, TryRngCore};

const STARTER: &[u8] = include_bytes!("../../../../../../apps/web/src/assets/om-starter.ompack");
/// A 24 by 24 lossless WebP (the fixture the web client's tests use).
const WEBP_HEX: &str = "5249464664000000574542505650384c580000002f17c00500172010486cd21f710d81406217f4720b04128cecf6b778fee30f1530681bc951b4700ed07d81b0288ec443a8e179054244ff2780a50a340df8b4f45469f9e71f13aabdfcf3ef799f06d64bf8b4f49a06a02c05";

fn webp() -> Vec<u8> {
    unhex(WEBP_HEX).unwrap()
}

/// The same picture with an EXIF chunk, as a camera or an image tool would leave it.
fn with_exif() -> Vec<u8> {
    let plain = webp();
    let mut out = plain[..12].to_vec();
    out.extend(b"VP8X");
    out.extend(10_u32.to_le_bytes());
    out.extend([0x18, 0, 0, 0, 23, 0, 0, 23, 0, 0]);
    out.extend(&plain[12..]);
    out.extend(b"EXIF");
    out.extend(4_u32.to_le_bytes());
    out.extend(b"here");
    let size = u32::try_from(out.len() - 8).unwrap();
    out[4..8].copy_from_slice(&size.to_le_bytes());
    out
}

#[test]
fn the_bundled_starter_pack_reviews_as_an_unsigned_sticker_pack() {
    let review = Packs::default().review_file(STARTER).unwrap();
    assert_eq!(review.preview.title, "OM starter stickers");
    assert_eq!(review.preview.item_count, 20);
    assert!(review.preview.signed_by.is_empty());
}

#[test]
fn my_stickers_add_remove_and_export_without_metadata() {
    let mut packs = Packs::default();
    let first = packs
        .add_sticker(&mut OsRng.unwrap_err(), "Wave", &with_exif())
        .unwrap();
    let second = packs
        .add_sticker(&mut OsRng.unwrap_err(), "Nod", &webp())
        .unwrap();
    let [(id, view)] = &packs.list()[..] else {
        panic!("one pack")
    };
    assert!(view.mine && view.shareable && view.item_count == 2);
    let id: [u8; 32] = unhex(id).unwrap().try_into().unwrap();
    let items = packs.picker(id).unwrap().items;
    assert!(items.iter().all(|i| i.cached));
    let asset = packs
        .cached_asset(id, view.release_id, &items[0].item_id)
        .unwrap();
    let Ok(Opened::Renderable { plaintext, .. }) = asset.open(&first.ciphertext) else {
        panic!("renderable")
    };
    assert!(!plaintext.windows(4).any(|w| w == b"EXIF" || w == b"here"));

    let cached = vec![first.ciphertext.clone(), second.ciphertext.clone()];
    let file = packs.export_file(id, &cached).unwrap();
    let review = Packs::default().review_file(&file).unwrap();
    assert_ne!(review.preview.pack_id, hex(&id));
    assert_eq!(packs.export_file(id, &cached[..1]), Err("cache_incomplete"));

    packs.remove_sticker(&items[0].item_id).unwrap();
    assert_eq!(packs.list()[0].1.item_count, 1);
    packs.remove_sticker(&items[1].item_id).unwrap();
    assert!(packs.is_empty());
}

#[test]
fn a_full_pack_or_a_non_webp_is_refused_and_changes_nothing() {
    let mut packs = Packs::default();
    assert!(
        packs
            .add_sticker(&mut OsRng.unwrap_err(), "x", b"not a picture")
            .is_err()
    );
    assert!(
        packs
            .add_sticker(&mut OsRng.unwrap_err(), "  ", &webp())
            .is_err()
    );
    assert!(packs.is_empty());
    for _ in 0..MY_STICKERS_MAX {
        packs
            .add_sticker(&mut OsRng.unwrap_err(), "x", &webp())
            .unwrap();
    }
    assert_eq!(
        packs
            .add_sticker(&mut OsRng.unwrap_err(), "x", &webp())
            .err(),
        Some("pack_full")
    );
}

/// `node build/starter-stickers.mjs` runs this to write the bundled pack from the rendered art.
#[test]
#[ignore = "writes apps/web/src/assets/om-starter.ompack"]
fn write_starter_pack() {
    let dir = std::path::PathBuf::from(std::env::var("OM_STARTER_DIR").unwrap());
    let names = std::fs::read_to_string(dir.join("names.tsv")).unwrap();
    let rows: Vec<(&str, &str, Vec<u8>)> = names
        .lines()
        .map(|line| {
            let (id, label) = line.split_once('\t').unwrap();
            (
                id,
                label,
                std::fs::read(dir.join(format!("{id}.webp"))).unwrap(),
            )
        })
        .collect();
    let rows: Vec<(&str, &str, &[u8])> = rows.iter().map(|(a, b, c)| (*a, *b, &c[..])).collect();
    let file = build_sticker_pack(&mut OsRng.unwrap_err(), "OM starter stickers", &rows).unwrap();
    std::fs::write(
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../apps/web/src/assets/om-starter.ompack"
        ),
        file,
    )
    .unwrap();
}

#[test]
fn a_saved_gif_is_kept_sealed_and_opens_again() {
    let mut rng = OsRng.unwrap_err();
    let mut packs = Packs::default();
    let gif = b"GIF89a\x01\x00\x01\x00\x80\x00\x00".to_vec();
    assert!(packs.save_gif(&mut rng, "x", "", b"not a gif").is_err());
    let kept = packs
        .save_gif(&mut rng, "Waving\ncat", "Ann", &gif)
        .unwrap();
    assert!(!kept.ciphertext.windows(gif.len()).any(|w| w == gif));
    let list = packs.saved_gifs();
    assert_eq!(list[0].title, "Wavingcat");
    assert!(packs.cache_digests().contains(&list[0].id));
    assert_eq!(packs.open_gif(&list[0].id, &kept.ciphertext).unwrap(), gif);
    // The inventory survives its own record, beside the packs.
    let back: Packs = serde_json::from_slice(&serde_json::to_vec(&packs).unwrap()).unwrap();
    assert_eq!(back, packs);
    assert!(!back.is_empty());
    packs.remove_gif(&list[0].id).unwrap();
    assert!(packs.cache_digests().is_empty() && packs.is_empty());
}
