//! PD-489 해 찾기: `AllDifferent`(`dif`), GRG 분기 한정(`int`/`bin`/`dif`), 진화 해법(`Method::Evolutionary`).

use consorsoffice_sheet::whatif::solver::{
    solve, Constraint, Goal, Method, Relation, Rhs, SolveStatus, SolverOptions, SolverProblem,
    MAX_ALL_DIFFERENT_VARS,
};
use consorsoffice_sheet::whatif::CellAddr;
use consorsoffice_sheet::WorkbookEngine;
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;

fn cell(a1: &str) -> CellAddr {
    let at = consorsoffice_sheet::PackedCellCoordinate::parse_a1(a1).unwrap();
    CellAddr::new("S", at.row(), at.col()).unwrap()
}

fn book(cells: &[(&str, &str)]) -> WorkbookEngine {
    let mut wb = WorkbookEngine::new();
    wb.add_sheet("S");
    for (a1, raw) in cells {
        wb.set_cell("S", a1, *raw).unwrap();
    }
    wb
}

fn dif(vars: &[&str]) -> Constraint {
    Constraint {
        lhs: vars.iter().map(|v| cell(v)).collect(),
        relation: Relation::AllDifferent,
        rhs: Rhs::None,
    }
}

fn check_perm_1_to_n(vals: &[f64]) {
    let n = vals.len() as i64;
    let mut seen = HashSet::new();
    for &v in vals {
        let r = v.round();
        assert!((v - r).abs() < 1e-4, "expected integer, got {v}");
        let ri = r as i64;
        assert!((1..=n).contains(&ri), "expected 1..={n}, got {ri}");
        assert!(seen.insert(ri), "duplicate value {ri} in {vals:?}");
    }
}

#[test]
fn simplex_lp_solves_all_different_permutation() {
    // max 10*A1 + 20*A2 + 30*A3 s.t. A1:A3 AllDifferent -> A1=1, A2=2, A3=3 -> 140.
    let wb = book(&[
        ("A1", "1"),
        ("A2", "1"),
        ("A3", "1"),
        ("B1", "=10*A1+20*A2+30*A3"),
    ]);
    let p = SolverProblem {
        objective: cell("B1"),
        goal: Goal::Max,
        variables: vec![cell("A1"), cell("A2"), cell("A3")],
        constraints: vec![dif(&["A1", "A2", "A3"])],
        method: Method::SimplexLp,
        assume_non_negative: true,
        options: SolverOptions::default(),
        include_report: true,
    };
    let out = solve(&wb, &p, &AtomicBool::new(false)).unwrap();
    assert_eq!(out.status, SolveStatus::Optimal);
    check_perm_1_to_n(&out.values);
    assert!((out.objective.unwrap() - 140.0).abs() < 1e-4);
    let rep = out.report.expect("report generated");
    assert_eq!(rep.constraints[0].relation, Relation::AllDifferent);
}

#[test]
fn grg_solves_nonlinear_integer_binary_and_all_different_via_branch_and_bound() {
    // 1. Nonlinear integer: min (A1 - 2.3)^2 + (A2 - 3.7)^2 s.t. A1, A2 int, A1+A2 <= 6 -> (2, 4).
    let wb = book(&[
        ("A1", "0"),
        ("A2", "0"),
        ("B1", "=(A1-2.3)^2+(A2-3.7)^2"),
        ("C1", "=A1+A2"),
    ]);
    let p_int = SolverProblem {
        objective: cell("B1"),
        goal: Goal::Min,
        variables: vec![cell("A1"), cell("A2")],
        constraints: vec![
            Constraint {
                lhs: vec![cell("A1"), cell("A2")],
                relation: Relation::Int,
                rhs: Rhs::None,
            },
            Constraint {
                lhs: vec![cell("C1")],
                relation: Relation::Le,
                rhs: Rhs::Number(6.0),
            },
        ],
        method: Method::Grg,
        assume_non_negative: true,
        options: SolverOptions::default(),
        include_report: false,
    };
    let out_int = solve(&wb, &p_int, &AtomicBool::new(false)).unwrap();
    assert!(matches!(
        out_int.status,
        SolveStatus::Converged | SolveStatus::LimitReached
    ));
    assert!(
        (out_int.values[0] - 2.0).abs() < 1e-4,
        "{:?}",
        out_int.values
    );
    assert!(
        (out_int.values[1] - 4.0).abs() < 1e-4,
        "{:?}",
        out_int.values
    );

    // 2. Nonlinear binary knapsack: max 5*A1 + 4*A2 + 3*A3 s.t. A1..A3 bin, A1*A2 + A3 <= 1.5 -> (1, 1, 0) or (1, 0, 1) -> 9.
    let wb_bin = book(&[
        ("A1", "0"),
        ("A2", "0"),
        ("A3", "0"),
        ("B1", "=5*A1+4*A2+3*A3"),
        ("C1", "=A1*A2+A3"),
    ]);
    let p_bin = SolverProblem {
        objective: cell("B1"),
        goal: Goal::Max,
        variables: vec![cell("A1"), cell("A2"), cell("A3")],
        constraints: vec![
            Constraint {
                lhs: vec![cell("A1"), cell("A2"), cell("A3")],
                relation: Relation::Bin,
                rhs: Rhs::None,
            },
            Constraint {
                lhs: vec![cell("C1")],
                relation: Relation::Le,
                rhs: Rhs::Number(1.5),
            },
        ],
        method: Method::Grg,
        assume_non_negative: true,
        options: SolverOptions::default(),
        include_report: false,
    };
    let out_bin = solve(&wb_bin, &p_bin, &AtomicBool::new(false)).unwrap();
    assert!(matches!(
        out_bin.status,
        SolveStatus::Converged | SolveStatus::LimitReached
    ));
    for &v in &out_bin.values {
        assert!((v - 0.0).abs() < 1e-4 || (v - 1.0).abs() < 1e-4, "bin={v}");
    }
    assert!(out_bin.objective.unwrap() >= 8.99);

    // 3. Nonlinear AllDifferent: min (A1^2 - 1)^2 + (A2^2 - 9)^2 + (A3^2 - 4)^2 s.t. A1:A3 AllDifferent -> [1, 3, 2], obj=0.
    let wb_dif = book(&[
        ("A1", "1"),
        ("A2", "1"),
        ("A3", "1"),
        ("B1", "=(A1^2-1)^2+(A2^2-9)^2+(A3^2-4)^2"),
    ]);
    let p_dif = SolverProblem {
        objective: cell("B1"),
        goal: Goal::Min,
        variables: vec![cell("A1"), cell("A2"), cell("A3")],
        constraints: vec![dif(&["A1", "A2", "A3"])],
        method: Method::Grg,
        assume_non_negative: true,
        options: SolverOptions::default(),
        include_report: false,
    };
    let out_dif = solve(&wb_dif, &p_dif, &AtomicBool::new(false)).unwrap();
    assert!(matches!(
        out_dif.status,
        SolveStatus::Converged | SolveStatus::LimitReached
    ));
    check_perm_1_to_n(&out_dif.values);
}

#[test]
fn evolutionary_solver_deterministically_solves_nonlinear_and_all_different() {
    let wb = book(&[
        ("A1", "1"),
        ("A2", "2"),
        ("A3", "3"),
        ("A4", "4"),
        ("B1", "=A1*10 + A2*40 + A3*20 + A4*30"),
    ]);
    let p = SolverProblem {
        objective: cell("B1"),
        goal: Goal::Max,
        variables: vec![cell("A1"), cell("A2"), cell("A3"), cell("A4")],
        constraints: vec![dif(&["A1", "A2", "A3", "A4"])],
        method: Method::Evolutionary,
        assume_non_negative: true,
        options: SolverOptions {
            max_iterations: 120,
            ..SolverOptions::default()
        },
        include_report: true,
    };
    let out1 = solve(&wb, &p, &AtomicBool::new(false)).unwrap();
    let out2 = solve(&wb, &p, &AtomicBool::new(false)).unwrap();
    assert_eq!(out1.status, SolveStatus::Converged);
    assert_eq!(out1.values, out2.values, "deterministic PRNG");
    assert_eq!(out1.points, out2.points);
    check_perm_1_to_n(&out1.values);
    // Optimal assignment: A2=4(160) + A4=3(90) + A3=2(40) + A1=1(10) = 300
    assert!((out1.objective.unwrap() - 300.0).abs() < 1e-4, "{out1:?}");
    assert!(out1.report.is_some());

    // Evolutionary with non-smooth / nonlinear value target + integer + inequality
    let wb_nl = book(&[
        ("A1", "1"),
        ("A2", "1"),
        ("B1", "=ABS(A1*A2 - 12)"),
        ("C1", "=A1+A2"),
    ]);
    let p_nl = SolverProblem {
        objective: cell("B1"),
        goal: Goal::Min,
        variables: vec![cell("A1"), cell("A2")],
        constraints: vec![
            Constraint {
                lhs: vec![cell("A1"), cell("A2")],
                relation: Relation::Int,
                rhs: Rhs::None,
            },
            Constraint {
                lhs: vec![cell("C1")],
                relation: Relation::Le,
                rhs: Rhs::Number(7.0),
            },
        ],
        method: Method::Evolutionary,
        assume_non_negative: true,
        options: SolverOptions {
            max_iterations: 150,
            ..SolverOptions::default()
        },
        include_report: false,
    };
    let out_nl = solve(&wb_nl, &p_nl, &AtomicBool::new(false)).unwrap();
    assert_eq!(out_nl.status, SolveStatus::Converged);
    assert!(out_nl.objective.unwrap() < 0.01, "{out_nl:?}");
}

#[test]
fn all_different_over_variable_limit_fails_closed() {
    let wb = book(&[("B1", "=SUM(A1:A33)")]);
    let vars: Vec<CellAddr> = (1..=MAX_ALL_DIFFERENT_VARS + 1)
        .map(|r| cell(&format!("A{r}")))
        .collect();
    let p = SolverProblem {
        objective: cell("B1"),
        goal: Goal::Min,
        variables: vars.clone(),
        constraints: vec![Constraint {
            lhs: vars,
            relation: Relation::AllDifferent,
            rhs: Rhs::None,
        }],
        method: Method::Evolutionary,
        assume_non_negative: true,
        options: SolverOptions::default(),
        include_report: false,
    };
    assert!(solve(&wb, &p, &AtomicBool::new(false)).is_err());
}

#[test]
fn grg_bb_returns_limit_reached_on_budget_exhaustion_not_converged() {
    let wb = book(&[
        ("A1", "0.5"),
        ("A2", "0.5"),
        ("A3", "0.5"),
        ("B1", "=A1*A1 + A2*A2 + A3*A3"),
        ("C1", "=A1 + A2 + A3"),
    ]);
    let p = SolverProblem {
        objective: cell("B1"),
        goal: Goal::Min,
        variables: vec![cell("A1"), cell("A2"), cell("A3")],
        constraints: vec![
            Constraint {
                lhs: vec![cell("A1"), cell("A2"), cell("A3")],
                relation: Relation::Int,
                rhs: Rhs::None,
            },
            Constraint {
                lhs: vec![cell("C1")],
                relation: Relation::Ge,
                rhs: Rhs::Number(2.5),
            },
        ],
        method: Method::Grg,
        assume_non_negative: true,
        options: SolverOptions {
            max_iterations: 1,
            ..SolverOptions::default()
        },
        include_report: false,
    };
    let out = solve(&wb, &p, &AtomicBool::new(false)).unwrap();
    assert_eq!(
        out.status,
        SolveStatus::LimitReached,
        "exhausted point/node budget must report LimitReached, got {out:?}"
    );
}

#[test]
fn huge_finite_initial_value_1e308_stays_finite_in_evolutionary_and_grg_bb() {
    for method in [Method::Evolutionary, Method::Grg] {
        let mut wb = book(&[("A1", "1e308"), ("B1", "=1"), ("C1", "=A1*0 + 1")]);
        let p = SolverProblem {
            objective: cell("C1"),
            goal: Goal::Min,
            variables: vec![cell("A1")],
            constraints: vec![Constraint {
                lhs: vec![cell("A1")],
                relation: Relation::Int,
                rhs: Rhs::None,
            }],
            method,
            assume_non_negative: true,
            options: SolverOptions {
                max_iterations: 4,
                ..SolverOptions::default()
            },
            include_report: false,
        };
        let out = solve(&wb, &p, &AtomicBool::new(false))
            .unwrap_or_else(|e| panic!("{method:?} failed on 1e308 start: {e:?}"));
        assert!(
            out.values.iter().all(|v| v.is_finite()),
            "{method:?} returned non-finite values: {:?}",
            out.values
        );
        // Apply result back into workbook to verify finite put_number succeeds.
        wb.set_cell("S", "A1", out.values[0].to_string()).unwrap();
    }
}
