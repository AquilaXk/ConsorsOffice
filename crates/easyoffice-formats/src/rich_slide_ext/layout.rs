//! Z-order layout tree (`SlideNode`) and bounding-box calculation for grouped slide elements.

use std::collections::{HashMap, HashSet};

use super::{SlideExt, SlideGroup};
use crate::rich_slide::{SlideBox, SlideElement};

/// One entry of a slide's drawing order: an element (by position) or a group with its members in order.
#[derive(Debug, Clone, PartialEq)]
pub enum SlideNode<'a> {
    Leaf(usize),
    Group {
        id: &'a str,
        children: Vec<SlideNode<'a>>,
    },
}

impl SlideNode<'_> {
    fn min_leaf(&self) -> usize {
        match self {
            Self::Leaf(i) => *i,
            Self::Group { children, .. } => children.iter().map(Self::min_leaf).min().unwrap_or(0),
        }
    }
}

impl SlideExt {
    /// Elements in z-order with each top-level group written where its first member sits.
    pub fn layout<'a>(&'a self, elements: &[SlideElement]) -> Vec<SlideNode<'a>> {
        let index: HashMap<&str, usize> = elements
            .iter()
            .enumerate()
            .map(|(i, e)| (e.id(), i))
            .collect();
        let mut owner: Vec<Option<&SlideGroup>> = vec![None; elements.len()];
        // A group whose elements are not next to each other in the draw order cannot be written as one
        // shape without moving elements past others, so its elements are written in place, ungrouped.
        for g in self
            .top_groups()
            .into_iter()
            .filter(|g| self.is_contiguous(&g.id, &index))
        {
            for i in self.leaves_of(&g.id, &index) {
                owner[i] = Some(g);
            }
        }
        let mut done: HashSet<&str> = HashSet::new();
        let mut out = Vec::with_capacity(elements.len());
        for (i, group) in owner.into_iter().enumerate() {
            match group {
                None => out.push(SlideNode::Leaf(i)),
                Some(g) if done.insert(g.id.as_str()) => out.push(self.group_node(g, &index)),
                Some(_) => {}
            }
        }
        out
    }

    fn leaves_of(&self, id: &str, index: &HashMap<&str, usize>) -> Vec<usize> {
        if let Some(&i) = index.get(id) {
            return vec![i];
        }
        self.group_of(id).map_or_else(Vec::new, |g| {
            g.members
                .iter()
                .flat_map(|m| self.leaves_of(m, index))
                .collect()
        })
    }

    fn is_contiguous(&self, id: &str, index: &HashMap<&str, usize>) -> bool {
        let mut leaves = self.leaves_of(id, index);
        leaves.sort_unstable();
        leaves.windows(2).all(|w| w[1] == w[0] + 1)
    }

    /// The members of `g` as nodes; an inner group that is not contiguous is opened into its members.
    fn collect_kids<'a>(
        &'a self,
        g: &'a SlideGroup,
        index: &HashMap<&str, usize>,
        out: &mut Vec<SlideNode<'a>>,
    ) {
        for m in &g.members {
            match (index.get(m.as_str()), self.group_of(m)) {
                (Some(&i), _) => out.push(SlideNode::Leaf(i)),
                (None, Some(sub)) if self.is_contiguous(&sub.id, index) => {
                    out.push(self.group_node(sub, index));
                }
                (None, Some(sub)) => self.collect_kids(sub, index, out),
                (None, None) => {}
            }
        }
    }

    fn group_node<'a>(&'a self, g: &'a SlideGroup, index: &HashMap<&str, usize>) -> SlideNode<'a> {
        let mut kids = Vec::new();
        self.collect_kids(g, index, &mut kids);
        kids.sort_by_key(SlideNode::min_leaf);
        SlideNode::Group {
            id: &g.id,
            children: kids,
        }
    }

    /// Smallest upright box around a node, counting the rotation of every element in it.
    pub fn node_bounds(&self, node: &SlideNode<'_>, elements: &[SlideElement]) -> SlideBox {
        match node {
            SlideNode::Leaf(i) => {
                let el = &elements[*i];
                let rad = self
                    .fx_of(el.id())
                    .map_or(0.0, |f| f.rotation_deg)
                    .to_radians();
                let (sin, cos) = (rad.sin().abs(), rad.cos().abs());
                let r = el.rect();
                let (w, h) = (r.w * cos + r.h * sin, r.w * sin + r.h * cos);
                SlideBox {
                    x: r.x + (r.w - w) / 2.0,
                    y: r.y + (r.h - h) / 2.0,
                    w,
                    h,
                }
            }
            SlideNode::Group { children, .. } => children
                .iter()
                .map(|c| self.node_bounds(c, elements))
                .reduce(|a, b| {
                    let (x, y) = (a.x.min(b.x), a.y.min(b.y));
                    SlideBox {
                        x,
                        y,
                        w: (a.x + a.w).max(b.x + b.w) - x,
                        h: (a.y + a.h).max(b.y + b.h) - y,
                    }
                })
                .unwrap_or(SlideBox {
                    x: 0.0,
                    y: 0.0,
                    w: 0.0,
                    h: 0.0,
                }),
        }
    }
}
