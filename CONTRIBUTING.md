# 기여 안내

ConsorsOffice는 개인 프로젝트입니다.

- 이슈는 버그 신고와 기능 요청, 두 양식으로만 받습니다. [이슈 양식](https://github.com/AquilaXk/ConsorsOffice/issues/new/choose)에서 고르세요. 빈 이슈는 받지 않습니다.
- 버그 신고에는 모듈, 운영체제, 앱 버전, 재현 절차를 적고 문제 파일을 첨부해 주세요. 파일에 개인정보나 기밀이 없는지 확인해 주세요.
- 기능 요청은 프로젝트의 완성도 기준 안에서 판단합니다. 범위 밖이면 이유를 적어 닫습니다.
- 질문·사용법·아이디어 토론은 [Discussions](https://github.com/AquilaXk/ConsorsOffice/discussions)에 올려 주세요. 질문은 Q&A, 공지는 Announcements, 아이디어 토론은 Ideas, 활용 사례는 Show and tell, 나머지는 General입니다. 아이디어가 구체적인 요청이 되면 기능 요청 이슈로 옮겨 주세요.
- PR은 받지 않습니다.
- 보안 문제는 이슈로 올리지 말고 [SECURITY.md](SECURITY.md)의 비공개 신고를 이용해 주세요.

This is a personal project. Issues are accepted only through the two issue forms, bug report and feature request; blank issues are not accepted. Feature requests are judged against the project's completeness criteria, and out-of-scope ones are closed with a reason. Questions, usage help and idea discussions go to [Discussions](https://github.com/AquilaXk/ConsorsOffice/discussions): Q&A for questions, Announcements for news, Ideas for idea discussions (turn a concrete idea into a feature request issue), Show and tell for use cases and General for everything else. Pull requests are not accepted. Report security problems privately as described in [SECURITY.md](SECURITY.md).

## 커밋 컨벤션 (내부 개발 기준)

외부 PR은 받지 않지만, 저장소 내부 커밋은 CI(`scripts/check-commit-messages.mjs`)가 아래 Conventional Commits 1.0.0 규칙을 검사합니다.

커밋 제목은 Conventional Commits 1.0.0 형식인 `type(scope): subject`를 따릅니다. `scope`는 선택이며 소문자 모듈·영역으로 적고, 데이터 갱신은 `chore(data)`를 씁니다. `subject`는 영어 명령형으로 소문자로 시작하고 마침표 없이 72자 이내로 씁니다. 호환성 깨짐은 type/scope 뒤에 `!`를 붙입니다.

- type: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`
- 예: `feat(sheet): add pivot table refresh`, `fix: keep tab order after rename`
- 전환 기간에는 기존 `[Feat]`·`[Fix]`·`[Test]`·`[Chore]`·`[Docs]`·`[Refactor]`·`[Perf]`·`[Data]` 접두사의 한국어 제목도 허용합니다.
