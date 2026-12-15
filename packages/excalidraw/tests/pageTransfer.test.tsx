import React from "react";
import { act } from "@testing-library/react";
import { vi } from "vitest";

import { KEYS } from "@excalidraw/common";
import { CaptureUpdateAction, newElementWith } from "@excalidraw/element";

import type {
  ExcalidrawElement,
  ExcalidrawPathElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import * as Clipboard from "../clipboard";
import { actionCopy } from "../actions/actionClipboard";
import { serializeAsJSON } from "../data/json";
import { Excalidraw } from "../index";
import { computePageTransfer, getPageTransferIds } from "../pageTransfer";

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import {
  GlobalTestState,
  render,
  unmountComponent,
  waitFor,
} from "./test-utils";

import type { DrawingPage } from "../pages";
import type { NormalizedZoomValue } from "../types";

vi.mock("@excalidraw/common", async (importOriginal) => {
  const module = await importOriginal<typeof import("@excalidraw/common")>();
  const { mockThrottleRAF } = await import("./helpers/mocks");

  return {
    __esmodule: true,
    ...module,
    isDarwin: false,
    KEYS: {
      ...module.KEYS,
      CTRL_OR_CMD: "ctrlKey",
    },
    throttleRAF: mockThrottleRAF,
  };
});

const { h } = window;
const mouse = new Pointer("mouse");

type PageInternals = {
  createPage: () => void;
  selectPage: (pageId: string) => void;
  getPagesForPersistence: () => readonly DrawingPage[];
};
const pageInternals = () => h.app as unknown as PageInternals;

/** elements stored on a page, the open one included */
const pageElements = (pageId: string) =>
  h.app.getPages().find((page) => page.id === pageId)!.elements;

const live = (elements: readonly ExcalidrawElement[]) =>
  elements.filter(
    (element): element is NonDeletedExcalidrawElement => !element.isDeleted,
  );

/** looks an element up by id; deleted ones included */
const byId = (elements: readonly ExcalidrawElement[], id: string) =>
  elements.find((element) => element.id === id)! as NonDeletedExcalidrawElement;

/** visible properties a transfer must keep */
const visible = (element: ExcalidrawElement) => ({
  type: element.type,
  x: element.x,
  y: element.y,
  width: element.width,
  height: element.height,
  angle: element.angle,
  strokeColor: element.strokeColor,
  backgroundColor: element.backgroundColor,
  fillStyle: element.fillStyle,
  strokeWidth: element.strokeWidth,
  opacity: element.opacity,
  seed: element.seed,
});

const rect = (id: string, x = 0, y = 0, extra: object = {}) =>
  API.createElement({
    type: "rectangle",
    id,
    x,
    y,
    width: 100,
    height: 60,
    strokeColor: "#e03131",
    backgroundColor: "#ffec99",
    fillStyle: "solid",
    ...extra,
  });

let page1: string;
let page2: string;

/** two pages; page 1 holds `elements` and is open */
const setupPages = (elements: readonly ExcalidrawElement[]) => {
  page1 = h.app.getActivePageId();
  act(() => pageInternals().createPage());
  page2 = h.app.getActivePageId();
  act(() => pageInternals().selectPage(page1));
  // drawn by the user: part of page 1's history, like real elements
  act(() =>
    h.app.updateScene({
      elements,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    }),
  );
};

const sendPaste = (text: string) => {
  Keyboard.withModifierKeys({ ctrl: true }, () => {
    Keyboard.keyPress(KEYS.V);
    document.dispatchEvent(
      Clipboard.createPasteEvent({ types: { "text/plain": text } }),
    );
  });
};

/** runs Ctrl+C and returns what was written to the clipboard */
const copySelection = async () => {
  const event = new ClipboardEvent("copy", {
    clipboardData: new DataTransfer(),
  });
  await act(async () => {
    await h.app.actionManager.executeAction(actionCopy, "keyboard", event);
  });
  return event.clipboardData!.getData("text/plain");
};

beforeEach(async () => {
  unmountComponent();
  localStorage.clear();
  mouse.reset();
  await render(
    <Excalidraw
      autoFocus={true}
      handleKeyboardGlobally={true}
      initialData={{ appState: { zoom: { value: 1 as NormalizedZoomValue } } }}
    />,
  );
  Object.assign(document, {
    elementFromPoint: () => GlobalTestState.canvas,
  });
});

describe("cross-page copy and paste (#163)", () => {
  it("pastes copies at the original position on another page and keeps the originals", async () => {
    setupPages([
      rect("a", 40, 50, { angle: 0.5 }),
      rect("b", 300, 120, { groupIds: ["g"] }),
      rect("c", 450, 120, { groupIds: ["g"] }),
    ]);
    API.setSelectedElements(live(h.elements));
    const json = await copySelection();
    expect(JSON.parse(json).sourcePageId).toBe(page1);

    act(() => pageInternals().selectPage(page2));
    sendPaste(json);

    await waitFor(() => expect(live(h.elements)).toHaveLength(3));
    const originals = live(pageElements(page1));
    expect(originals.map((element) => element.id)).toEqual(["a", "b", "c"]);

    const pasted = live(h.elements);
    pasted.forEach((copy, index) => {
      expect(copy.id).not.toBe(originals[index].id);
      expect({ ...visible(copy), seed: 0 }).toEqual({
        ...visible(originals[index]),
        seed: 0,
      });
    });
    // the group is kept, under a new group id
    expect(pasted[1].groupIds).toHaveLength(1);
    expect(pasted[1].groupIds).toEqual(pasted[2].groupIds);
    expect(pasted[1].groupIds).not.toEqual(["g"]);
  });

  it("still pastes at the cursor on the same page", async () => {
    setupPages([rect("a", 40, 50)]);
    const json = Clipboard.serializeAsClipboardJSON({
      elements: h.elements as any,
      files: null,
      sourcePageId: page1,
    });
    mouse.moveTo(600, 500);
    sendPaste(json);

    await waitFor(() => expect(live(h.elements)).toHaveLength(2));
    expect(live(h.elements)[1].x).not.toBe(40);
  });

  it("copying a motion path copies the element it moves", async () => {
    const target = rect("target", 0, 0);
    const path = API.createElement({
      type: "path",
      id: "path",
      targetElementId: "target",
    });
    setupPages([target, path]);
    API.setSelectedElements([path]);

    const json = await copySelection();
    const copied = JSON.parse(json).elements as ExcalidrawElement[];
    expect(copied.map((element) => element.id).sort()).toEqual([
      "path",
      "target",
    ]);

    act(() => pageInternals().selectPage(page2));
    sendPaste(json);
    await waitFor(() => expect(live(h.elements)).toHaveLength(2));

    const pastedPath = live(h.elements).find(
      (element) => element.type === "path",
    ) as ExcalidrawPathElement;
    const pastedTarget = live(h.elements).find(
      (element) => element.type === "rectangle",
    )!;
    expect(pastedPath.targetElementId).toBe(pastedTarget.id);
  });
});

describe("moving elements to another page (#163)", () => {
  const move = (ids: string[]) =>
    act(() => {
      h.app.moveElementsToPage(ids, page2);
    });

  it("removes the elements from the source page and adds them to the target page", () => {
    setupPages([rect("a", 40, 50, { angle: 1 }), rect("stay", 400, 0)]);
    const original = byId(h.elements, "a");
    move(["a"]);

    expect(h.app.getActivePageId()).toBe(page1);
    expect(byId(h.elements, "a").isDeleted).toBe(true);
    expect(live(h.elements).map((element) => element.id)).toEqual(["stay"]);

    const moved = live(pageElements(page2));
    expect(moved).toHaveLength(1);
    expect(moved[0].id).not.toBe("a");
    expect(visible(moved[0])).toEqual(visible(original));
    expect(h.state.selectedElementIds).toEqual({});
  });

  it("keeps the relationships inside the moved set", () => {
    const left = rect("left", 0, 0, { groupIds: ["g"] });
    const right = rect("right", 300, 0, { groupIds: ["g"] });
    const arrow = API.createElement({
      type: "arrow",
      id: "arrow",
      x: 100,
      y: 30,
      width: 200,
      height: 0,
      groupIds: ["g"],
      startBinding: { elementId: "left", fixedPoint: [1, 0.5], mode: "orbit" },
      endBinding: { elementId: "right", fixedPoint: [0, 0.5], mode: "orbit" },
    } as any);
    setupPages([
      newElementWith(left, { boundElements: [{ id: "arrow", type: "arrow" }] }),
      newElementWith(right, {
        boundElements: [{ id: "arrow", type: "arrow" }],
      }),
      arrow,
    ]);
    // one member is enough: the group travels as a whole
    move(["left"]);

    const moved = live(pageElements(page2));
    expect(moved).toHaveLength(3);
    const [nextLeft, nextRight, nextArrow] = moved as any[];
    expect(nextRight.x - nextLeft.x).toBe(300);
    expect(new Set(moved.map((element) => element.groupIds[0])).size).toBe(1);
    expect(nextArrow.startBinding.elementId).toBe(nextLeft.id);
    expect(nextArrow.endBinding.elementId).toBe(nextRight.id);
    expect(nextLeft.boundElements).toEqual([
      { id: nextArrow.id, type: "arrow" },
    ]);
  });

  it("unbinds arrows from shapes that stay behind, on both pages", () => {
    const shape = rect("shape", 0, 0, {
      boundElements: [{ id: "arrow", type: "arrow" }],
    });
    const arrow = API.createElement({
      type: "arrow",
      id: "arrow",
      x: 100,
      y: 30,
      width: 200,
      height: 0,
      startBinding: { elementId: "shape", fixedPoint: [1, 0.5], mode: "orbit" },
    } as any);
    setupPages([shape, arrow]);

    move(["arrow"]);
    expect(byId(h.elements, "shape").boundElements).toEqual([]);
    expect((live(pageElements(page2))[0] as any).startBinding).toBeNull();
  });

  it("a frame takes its children, and bound text goes with its container", () => {
    const frame = API.createElement({
      type: "frame",
      id: "frame",
      width: 500,
      height: 500,
    });
    const child = rect("child", 10, 10, {
      frameId: "frame",
      boundElements: [{ id: "label", type: "text" }],
    });
    const label = API.createElement({
      type: "text",
      id: "label",
      text: "hi",
      containerId: "child",
      frameId: "frame",
    } as any);
    setupPages([frame, child, label, rect("outside", 800, 0)]);

    expect([...getPageTransferIds(h.elements, ["frame"])].sort()).toEqual([
      "child",
      "frame",
      "label",
    ]);
    move(["frame"]);

    const moved = live(pageElements(page2)) as any[];
    expect(moved.map((element) => element.type)).toEqual([
      "frame",
      "rectangle",
      "text",
    ]);
    const [nextFrame, nextChild, nextLabel] = moved;
    expect(nextChild.frameId).toBe(nextFrame.id);
    expect(nextLabel.containerId).toBe(nextChild.id);
    expect(live(h.elements).map((element) => element.id)).toEqual(["outside"]);
  });

  it("moving a motion path takes its target along (G)", () => {
    setupPages([
      rect("target", 0, 0),
      API.createElement({
        type: "path",
        id: "path",
        targetElementId: "target",
      }),
    ]);
    move(["path"]);

    const moved = live(pageElements(page2)) as any[];
    expect(moved).toHaveLength(2);
    const nextTarget = moved.find((element) => element.type === "rectangle");
    const nextPath = moved.find((element) => element.type === "path");
    expect(nextPath.targetElementId).toBe(nextTarget.id);
    expect(live(h.elements)).toHaveLength(0);
  });

  it("moving the target alone deletes its motion path (G)", () => {
    setupPages([
      rect("target", 0, 0),
      API.createElement({
        type: "path",
        id: "path",
        targetElementId: "target",
      }),
    ]);
    move(["target"]);

    expect(byId(h.elements, "path").isDeleted).toBe(true);
    expect(live(pageElements(page2)).map((element) => element.type)).toEqual([
      "rectangle",
    ]);
  });

  it("moving a mask frees the elements left behind and keeps the mask (H)", () => {
    const mask = { ...rect("mask", 0, 0), maskEnabled: true };
    const masked = { ...rect("masked", 20, 20), maskIds: ["mask"] };
    setupPages([mask, masked] as ExcalidrawElement[]);
    move(["mask"]);

    expect(byId(h.elements, "masked").maskIds).toBeNull();
    const [nextMask] = live(pageElements(page2));
    expect(nextMask.maskEnabled).toBe(true);
  });

  it("computes nothing for an unknown selection", () => {
    const elements = [rect("a")];
    const { toMove, nextSourceElements } = computePageTransfer(elements, [
      "missing",
    ]);
    expect(toMove).toEqual([]);
    expect(nextSourceElements).toEqual(elements);
  });

  it("is two separate undo steps, one per page", () => {
    setupPages([rect("a", 40, 50)]);
    move(["a"]);
    expect(live(h.elements)).toHaveLength(0);

    // undo on the source page brings the element back there
    Keyboard.undo();
    expect(live(h.elements).map((element) => element.id)).toEqual(["a"]);
    expect(live(pageElements(page2))).toHaveLength(1);

    // undo on the destination page removes the copy
    act(() => pageInternals().selectPage(page2));
    expect(live(h.elements)).toHaveLength(1);
    Keyboard.undo();
    expect(live(h.elements)).toHaveLength(0);
    Keyboard.redo();
    expect(live(h.elements)).toHaveLength(1);

    act(() => pageInternals().selectPage(page1));
    Keyboard.redo();
    expect(live(h.elements)).toHaveLength(0);
  });

  it("never saves a live element twice", () => {
    setupPages([rect("a", 40, 50), rect("b", 200, 50)]);
    move(["a"]);

    const saved = JSON.parse(
      serializeAsJSON(
        h.elements,
        {
          ...h.state,
          pages: pageInternals().getPagesForPersistence(),
          activePageId: h.app.getActivePageId(),
        },
        {},
        "local",
      ),
    );
    const liveIds = (saved.elements as ExcalidrawElement[])
      .filter((element) => !element.isDeleted)
      .map((element) => element.id);
    expect(new Set(liveIds).size).toBe(liveIds.length);
    expect(liveIds).toHaveLength(2);
  });

  it("does nothing in view mode or onto the open page", () => {
    setupPages([rect("a")]);
    act(() => {
      expect(h.app.moveElementsToPage(["a"], page1)).toBe(false);
    });
    API.setAppState({ viewModeEnabled: true });
    act(() => {
      expect(h.app.moveElementsToPage(["a"], page2)).toBe(false);
    });
    expect(live(h.elements)).toHaveLength(1);
  });
});

describe("dragging elements onto a page tab (#163)", () => {
  let tab: HTMLButtonElement;

  beforeEach(() => {
    tab = document.createElement("button");
    document.body.appendChild(tab);
    // the tab sits right of x = 1000
    Object.assign(document, {
      elementFromPoint: (x: number) =>
        x > 1000 ? tab : GlobalTestState.canvas,
    });
  });

  afterEach(() => {
    tab.remove();
  });

  it("moves the dragged selection to the page whose tab it is dropped on", () => {
    setupPages([rect("a", 40, 50), rect("stay", 400, 400)]);
    tab.setAttribute("data-page-id", page2);
    API.setSelectedElements([byId(h.elements, "a")]);

    mouse.downAt(80, 70);
    mouse.moveTo(500, 300);
    mouse.moveTo(1200, 300);
    expect(h.state.pageTransferTargetId).toBe(page2);
    mouse.upAt(1200, 300);

    expect(h.state.pageTransferTargetId).toBeNull();
    expect(live(h.elements).map((element) => element.id)).toEqual(["stay"]);
    const [moved] = live(pageElements(page2));
    // where it was before the drag, not where it was dropped
    expect([moved.x, moved.y]).toEqual([40, 50]);

    // undo puts it back where it was before the drag
    Keyboard.undo();
    const restored = byId(h.elements, "a");
    expect(restored.isDeleted).toBe(false);
    expect([restored.x, restored.y]).toEqual([40, 50]);
  });

  it("ignores the open page's own tab", () => {
    setupPages([rect("a", 40, 50)]);
    tab.setAttribute("data-page-id", page1);
    API.setSelectedElements([byId(h.elements, "a")]);

    mouse.downAt(80, 70);
    mouse.moveTo(1200, 300);
    expect(h.state.pageTransferTargetId).toBeNull();
    mouse.upAt(1200, 300);

    expect(live(h.elements)).toHaveLength(1);
    expect(live(pageElements(page2))).toHaveLength(0);
  });
});
