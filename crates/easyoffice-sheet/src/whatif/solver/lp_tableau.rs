//! 유계 변수 밀집 단체법 표 커널(`lp_engine` 내부 전용).
//!
//! Bland 순환 방지 규칙(연속 퇴화 [`BLAND_TRIGGER`]회 초과 시 전환)과 Harris 2단계 비율 검정으로
//! Phase 1 / Phase 2 단체법 피벗을 수행한다.

use super::lp_engine::{LpError, FEAS_TOL, OPT_TOL, PIVOT_TOL, ZERO_TOL};

/// 단체법 한 회 풀이의 최대 피벗 횟수(퇴화·수치 불안정 시 무한 루프 방지).
pub(super) const MAX_SIMPLEX_ITERS: usize = 50_000;
/// 연속 퇴화 피벗 횟수가 이 값을 넘으면 Bland 규칙으로 전환한다.
const BLAND_TRIGGER: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum VarState {
    Basic(usize),
    AtLower,
    AtUpper,
    Locked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SimplexResult {
    Optimal,
    Unbounded,
}

/// 유계 변수 밀집 단체법 표.
/// 불변식: 각 행 `i`에 대해 `y_{B_i} + sum_{j notin B} T[i,j] * (y_j - bar_y_j) = bar_y[i]`.
pub(super) struct Tableau {
    m: usize,
    cols: usize,
    data: Vec<f64>,
    pub(super) bar_y: Vec<f64>,
    pub(super) upper: Vec<f64>,
    pub(super) basis: Vec<usize>,
    pub(super) state: Vec<VarState>,
    rc: Vec<f64>,
    pub(super) z: f64,
    pub(super) rhs_scale: f64,
}

impl Tableau {
    pub(super) fn new(
        m: usize,
        cols: usize,
        upper: Vec<f64>,
        basis: Vec<usize>,
        bar_y: Vec<f64>,
    ) -> Self {
        let mut state = vec![VarState::AtLower; cols];
        for (i, &b) in basis.iter().enumerate() {
            state[b] = VarState::Basic(i);
        }
        let rhs_scale = bar_y.iter().copied().fold(0.0f64, |a, b| a.max(b.abs()));
        Self {
            m,
            cols,
            data: vec![0.0; m * cols],
            bar_y,
            upper,
            basis,
            state,
            rc: vec![0.0; cols],
            z: 0.0,
            rhs_scale,
        }
    }

    #[inline]
    pub(super) fn get(&self, row: usize, col: usize) -> f64 {
        self.data[row * self.cols + col]
    }

    #[inline]
    pub(super) fn set(&mut self, row: usize, col: usize, val: f64) {
        self.data[row * self.cols + col] = val;
    }

    pub(super) fn load_objective(&mut self, obj: &[f64]) {
        self.z = 0.0;
        for (i, &b) in self.basis.iter().enumerate() {
            self.z += obj[b] * self.bar_y[i];
        }
        for (j, &st) in self.state.iter().enumerate() {
            if st == VarState::AtUpper {
                self.z += obj[j] * self.upper[j];
            }
        }
        for j in 0..self.cols {
            if matches!(self.state[j], VarState::Basic(_) | VarState::Locked) {
                self.rc[j] = 0.0;
                continue;
            }
            let mut sum = 0.0;
            for (i, &b) in self.basis.iter().enumerate() {
                let cb = obj[b];
                if cb != 0.0 {
                    sum += cb * self.data[i * self.cols + j];
                }
            }
            self.rc[j] = obj[j] - sum;
        }
    }

    pub(super) fn iterate_with_limit(
        &mut self,
        active_cols: usize,
        max_iters: usize,
    ) -> Result<SimplexResult, LpError> {
        let mut degen_streak = 0usize;
        for _ in 0..max_iters {
            let use_bland = degen_streak >= BLAND_TRIGGER;
            let Some((enter, dir)) = self.select_entering(active_cols, use_bland) else {
                return Ok(SimplexResult::Optimal);
            };
            let Some(step) = self.ratio_test(enter, dir, use_bland) else {
                return Ok(SimplexResult::Unbounded);
            };
            match step {
                PivotStep::BoundFlip(delta) => {
                    let signed = dir * delta;
                    for i in 0..self.m {
                        let v = self.bar_y[i] - self.data[i * self.cols + enter] * signed;
                        self.bar_y[i] = clamp_basic(v, self.upper[self.basis[i]]);
                    }
                    self.z += self.rc[enter] * signed;
                    self.state[enter] = if dir > 0.0 {
                        VarState::AtUpper
                    } else {
                        VarState::AtLower
                    };
                    degen_streak = 0;
                }
                PivotStep::Exchange {
                    row,
                    delta,
                    leave_to_upper,
                } => {
                    if delta <= ZERO_TOL {
                        degen_streak += 1;
                    } else {
                        degen_streak = 0;
                    }
                    self.pivot(row, enter, dir * delta, leave_to_upper);
                }
            }
        }
        Err(LpError::Numerical(
            "단체법 반복 한도를 초과했습니다".to_string(),
        ))
    }

    fn select_entering(&self, active_cols: usize, bland: bool) -> Option<(usize, f64)> {
        let mut best: Option<(usize, f64, f64)> = None;
        for j in 0..active_cols {
            let dir = match self.state[j] {
                VarState::AtLower if self.rc[j] < -OPT_TOL => 1.0,
                VarState::AtUpper if self.rc[j] > OPT_TOL => -1.0,
                _ => continue,
            };
            if bland {
                return Some((j, dir));
            }
            let mag = self.rc[j].abs();
            if best.is_none_or(|(_, _, prev)| mag > prev) {
                best = Some((j, dir, mag));
            }
        }
        best.map(|(j, dir, _)| (j, dir))
    }

    fn ratio_test(&self, enter: usize, dir: f64, bland: bool) -> Option<PivotStep> {
        let flip_max = self.upper[enter];
        let mut min_ratio = flip_max;
        let mut harris_cap = flip_max;
        let mut any_row = false;

        for i in 0..self.m {
            let d = dir * self.data[i * self.cols + enter];
            if d > PIVOT_TOL {
                any_row = true;
                let strict = self.bar_y[i].max(0.0) / d;
                let relaxed = (self.bar_y[i] + FEAS_TOL).max(0.0) / d;
                if strict < min_ratio {
                    min_ratio = strict;
                }
                if relaxed < harris_cap {
                    harris_cap = relaxed;
                }
            } else if d < -PIVOT_TOL {
                let ub = self.upper[self.basis[i]];
                if ub.is_finite() {
                    any_row = true;
                    let room = ub - self.bar_y[i];
                    let strict = room.max(0.0) / (-d);
                    let relaxed = (room + FEAS_TOL).max(0.0) / (-d);
                    if strict < min_ratio {
                        min_ratio = strict;
                    }
                    if relaxed < harris_cap {
                        harris_cap = relaxed;
                    }
                }
            }
        }

        if !any_row && !flip_max.is_finite() {
            return None;
        }
        if flip_max.is_finite() && flip_max <= min_ratio + ZERO_TOL {
            return Some(PivotStep::BoundFlip(flip_max));
        }

        let mut chosen: Option<(usize, f64, bool, f64)> = None;
        for i in 0..self.m {
            let d = dir * self.data[i * self.cols + enter];
            let (strict, leave_upper, mag) = if d > PIVOT_TOL {
                (self.bar_y[i].max(0.0) / d, false, d)
            } else if d < -PIVOT_TOL {
                let ub = self.upper[self.basis[i]];
                if !ub.is_finite() {
                    continue;
                }
                ((ub - self.bar_y[i]).max(0.0) / (-d), true, -d)
            } else {
                continue;
            };

            if bland {
                if strict <= min_ratio + ZERO_TOL {
                    let better = match chosen {
                        None => true,
                        Some((prev_row, _, _, _)) => self.basis[i] < self.basis[prev_row],
                    };
                    if better {
                        chosen = Some((i, strict, leave_upper, mag));
                    }
                }
            } else if strict <= harris_cap {
                let better = match chosen {
                    None => true,
                    Some((_, _, _, prev_mag)) => mag > prev_mag,
                };
                if better {
                    chosen = Some((i, strict, leave_upper, mag));
                }
            }
        }

        chosen.map(|(row, delta, leave_to_upper, _)| PivotStep::Exchange {
            row,
            delta,
            leave_to_upper,
        })
    }

    fn apply_pivot_step(&mut self, row: usize, enter: usize, signed_delta: f64) {
        let enter_start = match self.state[enter] {
            VarState::AtUpper => self.upper[enter],
            _ => 0.0,
        };
        for i in 0..self.m {
            if i == row {
                continue;
            }
            let v = self.bar_y[i] - self.data[i * self.cols + enter] * signed_delta;
            self.bar_y[i] = clamp_basic(v, self.upper[self.basis[i]]);
        }
        self.bar_y[row] = clamp_basic(enter_start + signed_delta, self.upper[enter]);
    }

    fn pivot(&mut self, row: usize, enter: usize, signed_delta: f64, leave_to_upper: bool) {
        let leave = self.basis[row];
        self.apply_pivot_step(row, enter, signed_delta);
        self.z += self.rc[enter] * signed_delta;
        self.gauss_jordan(row, enter);

        self.basis[row] = enter;
        self.state[enter] = VarState::Basic(row);
        self.state[leave] = if leave_to_upper {
            VarState::AtUpper
        } else {
            VarState::AtLower
        };
    }

    /// Phase 1 종료 후 기저에 남은 인공 변수를 비인공 열로 교체한다.
    /// `bar_y[row]`에 양수 잔차가 남아 있어도 `signed_delta = bar_y[row] / piv`로 진입 변수와 다른 행의
    /// `bar_y[k]`를 함께 갱신해 표 불변식 `A * y = b`를 보존한다.
    pub(super) fn degenerate_swap(&mut self, row: usize, enter: usize) {
        let piv = self.data[row * self.cols + enter];
        let signed_delta = self.bar_y[row] / piv;
        let leave = self.basis[row];
        self.apply_pivot_step(row, enter, signed_delta);
        self.gauss_jordan(row, enter);
        self.basis[row] = enter;
        self.state[enter] = VarState::Basic(row);
        self.state[leave] = VarState::Locked;
    }

    fn gauss_jordan(&mut self, row: usize, col: usize) {
        let cols = self.cols;
        let piv = self.data[row * cols + col];
        let inv_piv = 1.0 / piv;
        let row_start = row * cols;
        for j in 0..cols {
            self.data[row_start + j] *= inv_piv;
        }
        self.data[row_start + col] = 1.0;

        for i in 0..self.m {
            if i == row {
                continue;
            }
            let factor = self.data[i * cols + col];
            if factor == 0.0 {
                continue;
            }
            let target_start = i * cols;
            for j in 0..cols {
                self.data[target_start + j] -= factor * self.data[row_start + j];
            }
            self.data[target_start + col] = 0.0;
        }

        let rc_factor = self.rc[col];
        if rc_factor != 0.0 {
            for j in 0..cols {
                self.rc[j] -= rc_factor * self.data[row_start + j];
            }
            self.rc[col] = 0.0;
        }
    }

    pub(super) fn primal_values(&self, count: usize) -> Vec<f64> {
        let mut y = vec![0.0; count];
        for (j, slot) in y.iter_mut().enumerate() {
            *slot = match self.state[j] {
                VarState::Basic(i) => clamp_basic(self.bar_y[i], self.upper[j]),
                VarState::AtUpper => self.upper[j],
                VarState::AtLower | VarState::Locked => 0.0,
            };
        }
        y
    }
}

#[derive(Debug, Clone, Copy)]
enum PivotStep {
    BoundFlip(f64),
    Exchange {
        row: usize,
        delta: f64,
        leave_to_upper: bool,
    },
}

#[inline]
fn clamp_basic(v: f64, ub: f64) -> f64 {
    if v < 0.0 && v > -1e-9 {
        0.0
    } else if ub.is_finite() && v > ub && v < ub + 1e-9 {
        ub
    } else {
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn degenerate_swap_preserves_positive_residual_invariant() {
        // 2행 3열(x0, x1, art):
        // 행 0: art + 2*x0 = 5e-4  (기저=art, 잔차 bar_y[0]=5e-4)
        // 행 1: x1  + 4*x0 = 10.0  (기저=x1, bar_y[1]=10.0)
        // art=0으로 잠그고 x0를 기저로 들이면 x0=2.5e-4, x1=10.0 - 4*2.5e-4 = 9.999여야 한다.
        let mut tab = Tableau::new(
            2,
            3,
            vec![f64::INFINITY, f64::INFINITY, f64::INFINITY],
            vec![2, 1],
            vec![5e-4, 10.0],
        );
        tab.set(0, 0, 2.0);
        tab.set(0, 2, 1.0);
        tab.set(1, 0, 4.0);
        tab.set(1, 1, 1.0);

        tab.degenerate_swap(0, 0);
        let y = tab.primal_values(2);
        let err0 = (2.0 * y[0] - 5e-4).abs();
        let err1 = (y[1] + 4.0 * y[0] - 10.0).abs();
        assert!(err0 < 1e-12, "row 0 residual broken: y={y:?} err0={err0}");
        assert!(err1 < 1e-12, "row 1 residual broken: y={y:?} err1={err1}");
    }

    #[test]
    fn harris_ratio_test_caps_cumulative_negative_drift_at_feas_tol() {
        // 행 0: 이미 bar_y[0] = -0.9 * FEAS_TOL 로 음수 경계 근처, d_0 = 1.0 -> 여유는 0.1 * FEAS_TOL 뿐이다.
        // 행 1: bar_y[1] = 0.8 * FEAS_TOL, d_1 = 2.0 (더 큰 피벗, strict = 0.4 * FEAS_TOL).
        // Harris 2단계가 bar_y[0] 음수 잔차를 보존해 harris_cap = 0.1 * FEAS_TOL 로 제한해야 하며,
        // 그렇지 않으면 행 1을 골라 bar_y[0]가 -1.3 * FEAS_TOL(< -FEAS_TOL)로 밀린다.
        let mut tab = Tableau::new(
            2,
            3,
            vec![f64::INFINITY; 3],
            vec![1, 2],
            vec![-0.9 * FEAS_TOL, 0.8 * FEAS_TOL],
        );
        tab.set(0, 0, 1.0);
        tab.set(0, 1, 1.0);
        tab.set(1, 0, 2.0);
        tab.set(1, 2, 1.0);
        let step = tab.ratio_test(0, 1.0, false).expect("bounded step");
        match step {
            PivotStep::Exchange { row, delta, .. } => {
                assert_eq!(
                    row, 0,
                    "must pick row 0 to avoid pushing bar_y[0] below -FEAS_TOL"
                );
                assert!(
                    tab.bar_y[0] - delta >= -FEAS_TOL - ZERO_TOL,
                    "drift exceeded -FEAS_TOL: {}",
                    tab.bar_y[0] - delta
                );
            }
            other => panic!("expected exchange on row 0, got {other:?}"),
        }
    }
}
