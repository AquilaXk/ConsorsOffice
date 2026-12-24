# subsetter 패치

- 출처: `subsetter` 0.2.6 소스. `src/` 27파일과 `LICENSE-MIT`·`LICENSE-APACHE`·`NOTICE`는 원본 그대로 둔다.
- 바꾼 파일과 줄 수: `Cargo.toml` 1줄(`[features]`의 `default = ["variable-fonts"]` → `default = []`)과 머리 주석 4줄. `variable-fonts` 기능 정의와 선택 의존성 3개는 그대로 둔다.
- 다시 적용할 곳: 원본 0.2.6 `Cargo.toml`의 `default`를 빈 목록으로 바꾸고 머리 주석을 붙인다. 루트 `Cargo.toml`과 `apps/quicklook/rust/Cargo.toml`의 `[patch.crates-io]` `subsetter` 경로가 이 사본을 연결한다(PD-762).
