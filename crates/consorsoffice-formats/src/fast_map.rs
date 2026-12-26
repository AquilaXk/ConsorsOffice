//! Seeded 64-bit hash map and set tuned for `u64` keys without offline hash collisions.

use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, Hasher};

/// Seeded 64-bit hasher tuned for `u64` identifiers while preventing offline hash collisions.
#[derive(Debug, Clone, Copy)]
pub struct FastU64Hasher {
    state: u64,
}

impl Hasher for FastU64Hasher {
    #[inline]
    fn write_u64(&mut self, i: u64) {
        let x = (self.state ^ i).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        self.state = x ^ (x >> 32);
    }

    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        self.state = crate::bytes_hash::hash_bytes(bytes, self.state);
    }

    #[inline]
    fn finish(&self) -> u64 {
        self.state
    }
}

/// Seeded `BuildHasher` for [`FastU64Hasher`].
#[derive(Debug, Clone, Copy)]
pub struct FastU64BuildHasher {
    seed: u64,
}

impl Default for FastU64BuildHasher {
    #[inline]
    fn default() -> Self {
        Self {
            seed: crate::bytes_hash::random_seed(),
        }
    }
}

impl BuildHasher for FastU64BuildHasher {
    type Hasher = FastU64Hasher;

    #[inline]
    fn build_hasher(&self) -> Self::Hasher {
        FastU64Hasher { state: self.seed }
    }
}

pub type FastU64Map<V> = HashMap<u64, V, FastU64BuildHasher>;
pub type FastU64Set = HashSet<u64, FastU64BuildHasher>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fast_u64_map_seeded_lookups_work() {
        let mut a = FastU64Map::default();
        let mut b = FastU64Map::default();
        for i in 0..256u64 {
            a.insert(i * 17 + 3, i);
            b.insert(i * 17 + 3, i);
        }
        assert_eq!(a.len(), 256);
        assert_eq!(a.get(&(10 * 17 + 3)), Some(&10));
        assert_ne!(a.hasher().seed, b.hasher().seed);
    }
}
