import {
  DEFAULT_EXPORT_PADDING,
  DEFAULT_FILENAME,
  IMAGE_MIME_TYPES,
  isFirefox,
  MIME_TYPES,
  cloneJSON,
  SVG_DOCUMENT_PREAMBLE,
  arrayToMap,
} from "@excalidraw/common";

import { getNonDeletedElements } from "@excalidraw/element";

import { isFrameLikeElement } from "@excalidraw/element";

import { getElementsOverlappingFrame } from "@excalidraw/element";

import type {
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  NonDeleted,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import {
  copyBlobToClipboardAsPng,
  copyTextToSystemClipboard,
} from "../clipboard";

import { t } from "../i18n";
import { getSelectedElements, isSomeElementSelected } from "../scene";
import { exportToCanvas, exportToSvg } from "../scene/export";
import { getLocallyVisibleElements } from "../scene/visibility";

import { blobToArrayBuffer, canvasToBlob } from "./blob";
import { downloadFile, fileSave } from "./filesystem";
import { serializeAsJSON } from "./json";

import type { ExportType } from "../scene/types";
import type { AppState, BinaryFiles } from "../types";

export { loadFromBlob } from "./blob";
export { loadFromJSON, saveAsJSON } from "./json";

export type ExportedElements = readonly NonDeletedExcalidrawElement[] & {
  _brand: "exportedElements";
};

export const prepareElementsForExport = (
  allElements: readonly ExcalidrawElement[],
  {
    selectedElementIds,
    hiddenCollaboratorIds,
    collaboratorDirectory,
    openPageId,
  }: Pick<AppState, "selectedElementIds"> &
    Partial<
      Pick<
        AppState,
        "hiddenCollaboratorIds" | "collaboratorDirectory" | "openPageId"
      >
    >,
  exportSelectionOnly: boolean,
) => {
  const nonDeletedElements = getNonDeletedElements(allElements);
  // exports only contain what's visible on this client
  const elements = hiddenCollaboratorIds
    ? getLocallyVisibleElements(nonDeletedElements, {
        hiddenCollaboratorIds,
        collaboratorDirectory: collaboratorDirectory ?? null,
        openPageId,
      })
    : nonDeletedElements;
  const elementsMap = arrayToMap(elements);

  const isExportingSelection =
    exportSelectionOnly &&
    isSomeElementSelected(elements, { selectedElementIds });

  let exportingFrame: NonDeleted<ExcalidrawFrameLikeElement> | null = null;
  let exportedElements = isExportingSelection
    ? getSelectedElements(
        elements,
        { selectedElementIds },
        {
          includeBoundTextElement: true,
        },
      )
    : elements;

  if (isExportingSelection) {
    const firstElement = exportedElements[0];
    if (exportedElements.length === 1 && isFrameLikeElement(firstElement)) {
      exportingFrame = firstElement;
      exportedElements = getElementsOverlappingFrame(
        elements,
        firstElement,
        elementsMap,
      );
    } else if (exportedElements.length > 1) {
      exportedElements = getSelectedElements(
        elements,
        { selectedElementIds },
        {
          includeBoundTextElement: true,
          includeElementsInFrames: true,
        },
      );
    }
  }

  return {
    exportingFrame,
    exportedElements: cloneJSON(exportedElements) as ExportedElements,
  };
};

type ImageExportOpts = {
  exportBackground: boolean;
  exportPadding?: number;
  viewBackgroundColor: string;
  exportingFrame: NonDeleted<ExcalidrawFrameLikeElement> | null;
};

const renderToSvg = (
  elements: ExportedElements,
  appState: AppState,
  files: BinaryFiles,
  {
    exportBackground,
    exportPadding = DEFAULT_EXPORT_PADDING,
    viewBackgroundColor,
    exportingFrame,
  }: ImageExportOpts,
  exportEmbedScene: boolean,
) =>
  exportToSvg(
    elements,
    {
      exportBackground,
      exportWithDarkMode: appState.exportWithDarkMode,
      viewBackgroundColor,
      exportPadding,
      exportScale: appState.exportScale,
      exportEmbedScene,
      // drawn in this client's layer order (#82)
      collaboratorLayeringEnabled: appState.collaboratorLayeringEnabled,
      collaboratorLayerOrder: appState.collaboratorLayerOrder,
      collaboratorDirectory: appState.collaboratorDirectory,
      collaborators: appState.collaborators,
      // co-owned elements follow their highest visible owner (#84)
      hiddenCollaboratorIds: appState.hiddenCollaboratorIds,
      pages: appState.pages,
      activePageId: appState.activePageId,
    },
    files,
    { exportingFrame },
  );

const renderToCanvas = (
  elements: ExportedElements,
  appState: AppState,
  files: BinaryFiles,
  {
    exportBackground,
    exportPadding = DEFAULT_EXPORT_PADDING,
    viewBackgroundColor,
    exportingFrame,
  }: ImageExportOpts,
) =>
  exportToCanvas(elements, appState, files, {
    exportBackground,
    viewBackgroundColor,
    exportPadding,
    exportingFrame,
  });

/** The contents of an exported image file. */
const renderToImageBlob = async (
  type: "png" | "svg",
  elements: ExportedElements,
  appState: AppState,
  files: BinaryFiles,
  opts: ImageExportOpts,
): Promise<Blob> => {
  if (type === "svg") {
    const svg = await renderToSvg(
      elements,
      appState,
      files,
      opts,
      appState.exportEmbedScene,
    );
    // adding SVG preamble so that older software parse the SVG file
    // properly
    return new Blob([SVG_DOCUMENT_PREAMBLE + svg.outerHTML], {
      type: MIME_TYPES.svg,
    });
  }

  const blob = await canvasToBlob(
    renderToCanvas(elements, appState, files, opts),
  );
  if (!appState.exportEmbedScene) {
    return blob;
  }
  const { encodePngMetadata } = await import("./image");
  return encodePngMetadata({
    blob,
    metadata: serializeAsJSON(elements, appState, files, "local"),
  });
};

const getImageExtension = (type: "png" | "svg", appState: AppState) =>
  appState.exportEmbedScene ? (`excalidraw.${type}` as const) : type;

export const exportCanvas = async (
  type: Exclude<ExportType, "backend">,
  elements: ExportedElements,
  appState: AppState,
  files: BinaryFiles,
  {
    name = appState.name || DEFAULT_FILENAME,
    fileHandle = null,
    ...opts
  }: ImageExportOpts & {
    /** filename, if applicable */
    name?: string;
    fileHandle?: FileSystemFileHandle | null;
  },
) => {
  if (elements.length === 0) {
    throw new Error(t("alerts.cannotExportEmptyCanvas"));
  }
  if (type === "svg" || type === "png") {
    return await fileSave(
      renderToImageBlob(type, elements, appState, files, opts),
      {
        description: type === "svg" ? "Export to SVG" : "Export to PNG",
        name,
        extension: getImageExtension(type, appState),
        mimeTypes: [IMAGE_MIME_TYPES[type]],
        fileHandle,
      },
    );
  } else if (type === "clipboard-svg") {
    const svg = await renderToSvg(elements, appState, files, opts, false);
    try {
      await copyTextToSystemClipboard(svg.outerHTML);
    } catch (e) {
      throw new Error(t("errors.copyToSystemClipboardFailed"));
    }
  } else if (type === "clipboard") {
    const tempCanvas = renderToCanvas(elements, appState, files, opts);
    try {
      const blob = canvasToBlob(tempCanvas);
      await copyBlobToClipboardAsPng(blob);
    } catch (error: any) {
      console.warn(error);
      if (error.name === "CANVAS_POSSIBLY_TOO_BIG") {
        throw new Error(t("canvasError.canvasTooBig"));
      }
      // TypeError *probably* suggests ClipboardItem not defined, which
      // people on Firefox can enable through a flag, so let's tell them.
      if (isFirefox && error.name === "TypeError") {
        throw new Error(
          `${t("alerts.couldNotCopyToClipboard")}\n\n${t(
            "hints.firefox_clipboard_write",
          )}`,
        );
      } else {
        throw new Error(t("alerts.couldNotCopyToClipboard"));
      }
    }
  } else {
    // shouldn't happen
    throw new Error("Unsupported export type");
  }
};

/** One image of a multi-page export (#164). */
export type PageImage = {
  /** without extension; must be unique within the export */
  name: string;
  elements: ExportedElements;
  appState: AppState;
};

const renderPageImages = async (
  type: "png" | "svg",
  images: readonly PageImage[],
  files: BinaryFiles,
) => {
  const rendered: { fileName: string; blob: Blob }[] = [];
  // one at a time, as each canvas can take a lot of memory
  for (const { name, elements, appState } of images) {
    rendered.push({
      fileName: `${name}.${getImageExtension(type, appState)}`,
      blob: await renderToImageBlob(type, elements, appState, files, {
        exportBackground: appState.exportBackground,
        viewBackgroundColor: appState.viewBackgroundColor,
        exportingFrame: null,
      }),
    });
  }
  return rendered;
};

/** Saves one image per page, together in a zip file (#164). */
export const exportPageImagesAsZip = async (
  type: "png" | "svg",
  images: readonly PageImage[],
  files: BinaryFiles,
  name: string,
) => {
  const createZip = async () => {
    const { zipSync } = await import("fflate");
    const entries: Record<string, Uint8Array<ArrayBuffer>> = {};
    for (const { fileName, blob } of await renderPageImages(
      type,
      images,
      files,
    )) {
      entries[fileName] = new Uint8Array(await blobToArrayBuffer(blob));
    }
    // PNGs are already compressed
    const zip = zipSync(entries, { level: type === "png" ? 0 : 6 });
    return new Blob([zip as Uint8Array<ArrayBuffer>], { type: MIME_TYPES.zip });
  };

  // not awaited, so that the save dialog opens while the click still counts
  return fileSave(createZip(), {
    description: "Zip file",
    name,
    extension: "zip",
    mimeTypes: [MIME_TYPES.zip],
  });
};

/**
 * Downloads one image file per page (#164). Nothing is downloaded if any page
 * fails to render.
 */
export const exportPageImagesAsFiles = async (
  type: "png" | "svg",
  images: readonly PageImage[],
  files: BinaryFiles,
  drawingName: string,
) => {
  for (const { fileName, blob } of await renderPageImages(
    type,
    images,
    files,
  )) {
    downloadFile(blob, `${drawingName} - ${fileName}`);
    // browsers drop some of the downloads if they start all at once
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};
