import { arrayToMap } from "@excalidraw/common";
import {
  duplicateElements,
  isFrameLikeElement,
  isPathElement,
  newElementWith,
  syncMovedIndices,
} from "@excalidraw/element";

import type {
  ExcalidrawElement,
  GroupId,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

/**
 * Cross-page transfer (#163): moving elements from one page to another.
 *
 * The move is split into two independent edits so that each page can undo its
 * half on its own:
 *  - the source page tombstones the moved elements and cuts every reference
 *    that pointed at them (`computePageTransfer`);
 *  - the destination page receives fresh copies with new ids
 *    (`addTransferredElementsToPage`), so an id never lives on two pages.
 */

/** marks a page tab that canvas elements can be dropped on */
export const PAGE_TRANSFER_TARGET_ATTRIBUTE = "data-page-id";

/**
 * The page whose tab is at the given viewport point, if any. Used while
 * dragging canvas elements, when the canvas holds pointer capture and the
 * tabs get no pointer events of their own.
 */
export const getPageTransferTargetAt = (
  clientX: number,
  clientY: number,
): string | null => {
  const tab = document
    .elementFromPoint?.(clientX, clientY)
    ?.closest(`[${PAGE_TRANSFER_TARGET_ATTRIBUTE}]`);
  return tab?.getAttribute(PAGE_TRANSFER_TARGET_ATTRIBUTE) ?? null;
};

/**
 * Expands the selection with everything that has to travel with it:
 * whole (outermost) groups, frame children, container <-> bound text, and the
 * element or group a motion path animates.
 */
export const getPageTransferIds = (
  elements: readonly ExcalidrawElement[],
  selectedIds: Iterable<ExcalidrawElement["id"]>,
): Set<ExcalidrawElement["id"]> => {
  const live = elements.filter((element) => !element.isDeleted);
  const elementsMap = arrayToMap(live);
  const ids = new Set<string>();
  const queue: string[] = [];

  const add = (id: string | null | undefined) => {
    if (id && !ids.has(id) && elementsMap.has(id)) {
      ids.add(id);
      queue.push(id);
    }
  };

  for (const id of selectedIds) {
    add(id);
  }

  while (queue.length) {
    const element = elementsMap.get(queue.pop()!)!;

    // a group travels as a whole (groupIds go innermost -> outermost)
    const outermostGroupId = element.groupIds[element.groupIds.length - 1];
    if (outermostGroupId) {
      for (const other of live) {
        if (other.groupIds.includes(outermostGroupId)) {
          add(other.id);
        }
      }
    }

    // a frame takes its children
    if (isFrameLikeElement(element)) {
      for (const other of live) {
        if (other.frameId === element.id) {
          add(other.id);
        }
      }
    }

    // container <-> bound text
    if ("containerId" in element) {
      add(element.containerId);
    }
    for (const bound of element.boundElements ?? []) {
      if (bound.type === "text") {
        add(bound.id);
      }
    }

    // a motion path takes what it moves
    if (isPathElement(element)) {
      add(element.targetElementId);
      if (element.targetGroupId) {
        for (const other of live) {
          if (other.groupIds.includes(element.targetGroupId)) {
            add(other.id);
          }
        }
      }
    }
  }

  return ids;
};

/**
 * Computes the source page after moving `selectedIds` (and their dependents)
 * away. The moved elements are tombstoned, and the elements left behind lose
 * every reference to them:
 *  - arrow bindings / `boundElements` entries are dropped;
 *  - elements masked by a moved mask are freed (`maskIds`);
 *  - motion paths whose target moved without them are deleted.
 */
export const computePageTransfer = (
  sourceElements: readonly ExcalidrawElement[],
  selectedIds: Iterable<ExcalidrawElement["id"]>,
): {
  /** live elements to move, in source order */
  toMove: NonDeletedExcalidrawElement[];
  nextSourceElements: ExcalidrawElement[];
} => {
  const movedIds = getPageTransferIds(sourceElements, selectedIds);

  const toMove = sourceElements.filter(
    (element): element is NonDeletedExcalidrawElement =>
      movedIds.has(element.id),
  );
  const movedGroupIds = new Set<GroupId>(
    toMove.flatMap((element) => element.groupIds),
  );

  if (!toMove.length) {
    return { toMove, nextSourceElements: sourceElements.slice() };
  }

  const nextSourceElements = sourceElements.map((element) => {
    if (movedIds.has(element.id)) {
      return newElementWith(element, { isDeleted: true });
    }
    if (element.isDeleted) {
      return element;
    }

    if (
      isPathElement(element) &&
      ((element.targetElementId && movedIds.has(element.targetElementId)) ||
        (element.targetGroupId && movedGroupIds.has(element.targetGroupId)))
    ) {
      return newElementWith(element, { isDeleted: true });
    }

    const updates: Record<string, unknown> = {};

    if (element.boundElements?.some((bound) => movedIds.has(bound.id))) {
      updates.boundElements = element.boundElements.filter(
        (bound) => !movedIds.has(bound.id),
      );
    }

    if (element.maskIds?.some((maskId) => movedIds.has(maskId))) {
      const maskIds = element.maskIds.filter((maskId) => !movedIds.has(maskId));
      updates.maskIds = maskIds.length ? maskIds : null;
    }

    for (const key of ["startBinding", "endBinding"] as const) {
      const binding = (element as any)[key] as {
        elementId: string;
      } | null;
      if (binding && movedIds.has(binding.elementId)) {
        updates[key] = null;
      }
    }

    return Object.keys(updates).length
      ? newElementWith(element, updates as Partial<ExcalidrawElement>)
      : element;
  });

  return { toMove, nextSourceElements };
};

/**
 * Copies the transferred elements onto the destination page with new ids
 * (keeping their seeds, positions and every other property) and puts them on
 * top. References inside the moved set are remapped; references to elements
 * that stayed behind (arrow bindings, frames, masks) are cleared.
 */
export const addTransferredElementsToPage = (
  toMove: readonly NonDeletedExcalidrawElement[],
  targetElements: readonly ExcalidrawElement[],
  overrides?: Parameters<typeof duplicateElements>[0]["overrides"],
): {
  added: NonDeletedExcalidrawElement[];
  nextTargetElements: ExcalidrawElement[];
} => {
  const { duplicatedElements } = duplicateElements({
    type: "everything",
    elements: toMove,
    randomizeSeed: false,
    preserveFrameChildrenOrder: true,
    overrides,
  });

  const nextTargetElements = syncMovedIndices(
    [...targetElements, ...duplicatedElements],
    arrayToMap(duplicatedElements),
  );

  return { added: duplicatedElements, nextTargetElements };
};
