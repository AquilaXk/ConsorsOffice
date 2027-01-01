/**
 * 선택 개체의 속성 조회·변경 라우팅 (Task #3230).
 *
 * 개체는 어디에 있느냐에 따라 setter/getter 가 갈린다 — 본문 도형, 본문 그림, 셀 안
 * (`cellPath`), 머리말/꼬리말(`headerFooter`, [Task #831]). 이 분기는 지금까지
 * `command/commands/insert.ts` 안에만 있었는데, **역연산 커맨드도 undo 시점에 같은 분기가
 * 필요하다.** 커맨드는 `services` 가 아니라 `WasmBridge` 만 받으므로 여기서 `wasm` 기준으로
 * 두고 양쪽이 함께 쓴다.
 *
 * 그림과 도형 모두 `noteRef` → `headerFooter` → `cellPath` → 본문 순서로 주소를 해석한다.
 * 조회와 적용이 같은 분기를 쓰므로 되돌리기도 같은 개체를 만진다.
 */

import type { CellPathLike, NoteControlRef } from '@/core/types';
import type { WasmBridge } from '@/core/wasm-bridge';

/** 선택 개체 ref — `cursor.selectedPictureRef` 와 정합 (headerFooter optional, [Task #831]). */
export type ObjectPropsRef = {
  sec: number;
  ppi: number;
  ci: number;
  type: string;
  cellPath?: CellPathLike;
  objectKind?: string;
  noteRef?: NoteControlRef & { objectType?: string };
  headerFooter?: { kind: 'header' | 'footer'; outerParaIdx: number; outerControlIdx: number };
};

/** 선택 개체의 현재 속성: 각주/미주 → 머리말/꼬리말 → 셀 경로 → 본문 순서로 조회한다. */

/** Same note object-type mapping as `noteObjectTypeForRef`, kept local to avoid an import cycle. */
function noteObjectTypeForRef(ref: ObjectPropsRef): string {
  const hinted = ref.noteRef?.objectType ?? ref.objectKind;
  if (typeof hinted === 'string') {
    switch (hinted) {
      case 'picture':
      case 'image':
        return 'picture';
      case 'equation': return 'equation';
      case 'line': return 'line';
      case 'chart':
      case 'ole':
        return 'chart';
      case 'table': return 'table';
      case 'textbox': return 'textbox';
      case 'shape':
      case 'group':
        return 'shape';
      default:
        break;
    }
  }
  switch (ref.type) {
    case 'image': return 'picture';
    case 'equation': return 'equation';
    case 'line': return 'line';
    case 'ole': return 'chart';
    default: return 'shape';
  }
}
export function getObjectProps(wasm: WasmBridge, ref: ObjectPropsRef): Record<string, unknown> {
  if (ref.noteRef) {
    return wasm.getNoteObjectProperties(ref.noteRef, noteObjectTypeForRef(ref));
  }
  if (ref.type === 'shape') {
    if (ref.headerFooter) {
      return wasm.getHeaderFooterShapeProperties(
        ref.sec,
        ref.headerFooter.outerParaIdx,
        ref.headerFooter.outerControlIdx,
        ref.ppi,
        ref.ci,
        ref.headerFooter.kind,
      ) as unknown as Record<string, unknown>;
    }
    if (ref.cellPath && ref.cellPath.length > 0) {
      return wasm.getCellShapePropertiesByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci) as unknown as Record<string, unknown>;
    }
    return wasm.getShapeProperties(ref.sec, ref.ppi, ref.ci) as unknown as Record<string, unknown>;
  }
  // [Task #831] 머리말/꼬리말 picture 는 별도 API. 미적용 시 본문 lookup 실패 → props 빈/stale
  // → 회전/대칭 무동작.
  if (ref.headerFooter) {
    return wasm.getHeaderFooterPictureProperties(
      ref.sec,
      ref.headerFooter.outerParaIdx,
      ref.headerFooter.outerControlIdx,
      ref.ppi,
      ref.ci,
      ref.headerFooter.kind,
    ) as unknown as Record<string, unknown>;
  }
  if (ref.cellPath && ref.cellPath.length > 0) {
    return wasm.getCellPicturePropertiesByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci) as unknown as Record<string, unknown>;
  }
  return wasm.getPictureProperties(ref.sec, ref.ppi, ref.ci) as unknown as Record<string, unknown>;
}

/**
 * 선택 개체에 속성을 적용한다.
 *
 * `getObjectProps` 와 **같은 분기**를 쓴다(HF 비대칭까지 포함해서). 조회 경로와 적용 경로가
 * 갈리면 before 를 읽은 개체와 되돌리는 개체가 달라진다.
 */
export function setObjectProps(
  wasm: WasmBridge,
  ref: ObjectPropsRef,
  props: Record<string, unknown>,
): unknown {
  if (ref.noteRef) {
    return wasm.setNoteObjectProperties(ref.noteRef, noteObjectTypeForRef(ref), props);
  }
  if (ref.type === 'shape') {
    if (ref.headerFooter) {
      return wasm.setHeaderFooterShapeProperties(
        ref.sec,
        ref.headerFooter.outerParaIdx,
        ref.headerFooter.outerControlIdx,
        ref.ppi,
        ref.ci,
        props,
        ref.headerFooter.kind,
      );
    }
    if (ref.cellPath && ref.cellPath.length > 0) {
      return wasm.setCellShapePropertiesByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci, props);
    }
    return wasm.setShapeProperties(ref.sec, ref.ppi, ref.ci, props);
  }
  if (ref.headerFooter) {
    return wasm.setHeaderFooterPictureProperties(
      ref.sec,
      ref.headerFooter.outerParaIdx,
      ref.headerFooter.outerControlIdx,
      ref.ppi,
      ref.ci,
      props,
      ref.headerFooter.kind,
    );
  }
  if (ref.cellPath && ref.cellPath.length > 0) {
    return wasm.setCellPicturePropertiesByPath(ref.sec, ref.ppi, ref.cellPath, ref.ci, props);
  }
  return wasm.setPictureProperties(ref.sec, ref.ppi, ref.ci, props);
}
