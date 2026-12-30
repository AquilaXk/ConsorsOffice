# pptx5-query 패치

- 출처: `pptx5-query` 0.9.6 crates.io 판본(소스 `src/` 11파일 그대로 복사; 0.9.3에서 시작해 0.9.6으로 갱신). `Cargo.toml`은 패키지 테스트와 읽지 않는 `README.md` 참조만 덜어 냈다.
- 바꾼 파일: `src/chart_compile/mod.rs` 4패턴(5호출). 너비나 높이가 매우 작은 차트(0 크기 개체 포함)에서 `.clamp(최솟값, 너비/높이 비례 최댓값)`의 최솟값이 최댓값보다 커져 `f64::clamp`가 패닉하던 문제를 고친다. 비례 상한을 고정 하한 이상으로 올려 정상 크기 차트의 출력은 같고 작은 차트는 하한 값으로 클램프된다.
- 다시 적용할 곳: 원본 0.9.6 `src/chart_compile/mod.rs`의 `clamp(220_000.0, wf * 0.28)`, `clamp(165_000.0, wf * 0.25)`, `clamp(228_000.0, wf * 0.28)`, `clamp(620_000.0, hf * 0.36)`의 상한을 각각 `(wf * 0.28).max(220_000.0)`, `(wf * 0.25).max(165_000.0)`, `(wf * 0.28).max(228_000.0)`, `(hf * 0.36).max(620_000.0)`로 바꾼다. 루트 `Cargo.toml`과 `apps/quicklook/rust/Cargo.toml`의 `[patch.crates-io]` `pptx5-query` 경로가 이 사본을 연결한다.
- 회귀 근거: `crates/consorsoffice-formats/tests/format_slide/pptx_fidelity_pd324.rs`의 0 크기 차트 PDF 내보내기 시험.
