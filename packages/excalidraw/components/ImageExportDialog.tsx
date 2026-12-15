import { exportToCanvas } from "@excalidraw/utils/export";
import React, { useEffect, useMemo, useRef, useState } from "react";

import {
  DEFAULT_EXPORT_PADDING,
  EXPORT_IMAGE_TYPES,
  isFirefox,
  EXPORT_SCALES,
  cloneJSON,
} from "@excalidraw/common";

import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";

import {
  actionExportWithDarkMode,
  actionChangeExportBackground,
  actionChangeExportEmbedScene,
  actionChangeExportScale,
  actionChangeProjectName,
} from "../actions/actionExport";
import { probablySupportsClipboardBlob } from "../clipboard";
import { prepareElementsForExport } from "../data";
import { canvasToBlob } from "../data/blob";
import { nativeFileSystemSupported } from "../data/filesystem";
import { useCopyStatus } from "../hooks/useCopiedIndicator";

import { t } from "../i18n";
import { isSomeElementSelected } from "../scene";

import { useApp } from "./App";
import { copyIcon, downloadIcon, helpIcon } from "./icons";
import { CustomFontsLicenseNotice } from "./CustomFontsLicenseNotice";
import { Dialog } from "./Dialog";
import { getPageIdsToExport, PageExportSelect } from "./PageExportSelect";
import { RadioGroup } from "./RadioGroup";
import { Switch } from "./Switch";
import { Tooltip } from "./Tooltip";
import { FilledButton } from "./FilledButton";

import "./ImageExportDialog.scss";

import type { PageExportSelection } from "./PageExportSelect";
import type { DrawingPage } from "../pages";
import type { ActionManager } from "../actions/manager";

import type { AppClassProperties, BinaryFiles, UIAppState } from "../types";

export const ErrorCanvasPreview = () => {
  return (
    <div>
      <h3>{t("canvasError.cannotShowPreview")}</h3>
      <p>
        <span>{t("canvasError.canvasTooBig")}</span>
      </p>
      <em>({t("canvasError.canvasTooBigTip")})</em>
    </div>
  );
};

type ImageExportModalProps = {
  pagesSnapshot: readonly DrawingPage[];
  activePageId: string;
  appStateSnapshot: Readonly<UIAppState>;
  elementsSnapshot: readonly NonDeletedExcalidrawElement[];
  files: BinaryFiles;
  actionManager: ActionManager;
  onExportImage: AppClassProperties["onExportImage"];
  name: string;
  exportWithDarkMode: boolean;
  setToast: (toast: { message: string } | null) => void;
};

const ImageExportModal = ({
  pagesSnapshot,
  activePageId,
  appStateSnapshot: openPageAppState,
  elementsSnapshot: openPageElements,
  files,
  actionManager,
  onExportImage,
  name,
  exportWithDarkMode,
  setToast,
}: ImageExportModalProps) => {
  const app = useApp();
  const [pageSelection, setPageSelection] = useState<PageExportSelection>({
    mode: "current",
    pageIds: [activePageId],
  });
  const pageIds = getPageIdsToExport(
    pageSelection,
    pagesSnapshot,
    activePageId,
  );
  const isMultiPageExport = pageIds.length > 1;
  const [savePagesAs, setSavePagesAs] = useState<"zip" | "files">("zip");
  // the page shown in the preview: the first one when exporting several
  const page =
    pagesSnapshot.find((page) => page.id === pageIds[0]) ??
    pagesSnapshot.find((page) => page.id === activePageId)!;
  const isOpenPage = page.id === activePageId;

  const elementsSnapshot = isOpenPage
    ? openPageElements
    : (page.elements as readonly NonDeletedExcalidrawElement[]);
  const appStateSnapshot = useMemo(
    () =>
      isOpenPage
        ? openPageAppState
        : {
            ...openPageAppState,
            ...page.settings,
            openPageId: openPageAppState.openPageId && page.id,
          },
    [isOpenPage, openPageAppState, page],
  );
  // single-page drawings export under the drawing's own name
  const exportedPage = pagesSnapshot.length > 1 ? page : undefined;

  const hasSelection =
    !isMultiPageExport &&
    isSomeElementSelected(elementsSnapshot, appStateSnapshot);

  const [projectName, setProjectName] = useState(name);
  const [exportSelectionOnly, setExportSelectionOnly] = useState(hasSelection);
  const [exportWithBackground, setExportWithBackground] = useState(
    appStateSnapshot.exportBackground,
  );
  const [embedScene, setEmbedScene] = useState(
    appStateSnapshot.exportEmbedScene,
  );
  const [exportScale, setExportScale] = useState(appStateSnapshot.exportScale);

  const previewRef = useRef<HTMLDivElement>(null);
  const previewRenderRequestIdRef = useRef(0);
  const [renderError, setRenderError] = useState<Error | null>(null);

  const { onCopy, copyStatus, resetCopyStatus } = useCopyStatus();

  useEffect(() => {
    // if user changes setting right after export to clipboard, reset the status
    // so they don't have to wait for the timeout to click the button again
    resetCopyStatus();
  }, [
    projectName,
    exportWithBackground,
    exportWithDarkMode,
    exportScale,
    embedScene,
    resetCopyStatus,
  ]);

  const { exportedElements, exportingFrame } = prepareElementsForExport(
    elementsSnapshot,
    appStateSnapshot,
    exportSelectionOnly && hasSelection,
  );

  const exportToFile = async (type: "png" | "svg") => {
    const res = isMultiPageExport
      ? await app.onExportPageImages(
          type,
          pagesSnapshot.filter((page) => pageIds.includes(page.id)),
          savePagesAs,
        )
      : await onExportImage(type, exportedElements, {
          exportingFrame,
          page: exportedPage,
        });
    if (!res.canceled) {
      setToast({
        message: res.skipped
          ? t("exportPages.emptyPagesSkipped", { count: res.skipped })
          : nativeFileSystemSupported
          ? "Image exported successfully!"
          : "Image download started!",
      });
    }
  };

  useEffect(() => {
    const previewNode = previewRef.current;
    if (!previewNode) {
      return;
    }
    const maxWidth = previewNode.offsetWidth;
    const maxHeight = previewNode.offsetHeight;
    if (!maxWidth) {
      return;
    }

    const requestId = ++previewRenderRequestIdRef.current;
    const isStaleRequest = () => {
      return requestId !== previewRenderRequestIdRef.current;
    };

    exportToCanvas({
      elements: exportedElements,
      appState: {
        ...appStateSnapshot,
        name: projectName,
        exportBackground: exportWithBackground,
        exportWithDarkMode,
        exportScale,
        exportEmbedScene: embedScene,
      },
      files,
      exportPadding: DEFAULT_EXPORT_PADDING,
      maxWidthOrHeight: Math.max(maxWidth, maxHeight),
      exportingFrame,
    })
      .then(async (canvas) => {
        if (isStaleRequest()) {
          return;
        }

        // If converting to blob fails, there's some problem that will likely
        // prevent preview and export (e.g. canvas too big).
        try {
          await canvasToBlob(canvas);
        } catch (error: any) {
          if (error.name === "CANVAS_POSSIBLY_TOO_BIG") {
            throw new Error(t("canvasError.canvasTooBig"));
          }
          throw error;
        }

        if (isStaleRequest()) {
          return;
        }

        setRenderError(null);
        previewNode.replaceChildren(canvas);
      })
      .catch((error) => {
        if (isStaleRequest()) {
          return;
        }

        console.error(error);
        setRenderError(error);
      });

    return () => {
      previewRenderRequestIdRef.current += 1;
    };
  }, [
    appStateSnapshot,
    files,
    exportedElements,
    exportingFrame,
    projectName,
    exportWithBackground,
    exportWithDarkMode,
    exportScale,
    embedScene,
  ]);

  return (
    <div className="ImageExportModal">
      <h3>{t("imageExportDialog.header")}</h3>
      <div className="ImageExportModal__preview">
        <div className="ImageExportModal__preview__canvas" ref={previewRef}>
          {renderError && <ErrorCanvasPreview />}
        </div>
        <div className="ImageExportModal__preview__filename">
          {!nativeFileSystemSupported && (
            <input
              type="text"
              className="TextInput"
              value={projectName}
              style={{ width: "30ch" }}
              onChange={(event) => {
                setProjectName(event.target.value);
                actionManager.executeAction(
                  actionChangeProjectName,
                  "ui",
                  event.target.value,
                );
              }}
            />
          )}
        </div>
      </div>
      <div className="ImageExportModal__settings">
        <h3>{t("imageExportDialog.header")}</h3>
        <CustomFontsLicenseNotice
          elements={
            isMultiPageExport
              ? pagesSnapshot.flatMap((page) =>
                  pageIds.includes(page.id) ? page.elements : [],
                )
              : exportedElements
          }
        />
        <PageExportSelect
          pages={pagesSnapshot}
          selection={pageSelection}
          onChange={setPageSelection}
        />
        {isMultiPageExport && (
          <>
            <ExportSetting label={t("exportPages.saveAs")} name="savePagesAs">
              <RadioGroup
                name="savePagesAs"
                value={savePagesAs}
                onChange={setSavePagesAs}
                choices={[
                  {
                    value: "zip",
                    label: t("exportPages.zip"),
                    ariaLabel: t("exportPages.zip"),
                  },
                  {
                    value: "files",
                    label: t("exportPages.files"),
                    ariaLabel: t("exportPages.files"),
                  },
                ]}
              />
            </ExportSetting>
            <p className="ImageExportModal__settings__hint">
              {savePagesAs === "zip"
                ? t("exportPages.zipHint")
                : t("exportPages.filesHint")}
            </p>
          </>
        )}
        {hasSelection && (
          <ExportSetting
            label={t("imageExportDialog.label.onlySelected")}
            name="exportOnlySelected"
          >
            <Switch
              name="exportOnlySelected"
              checked={exportSelectionOnly}
              onChange={(checked) => {
                setExportSelectionOnly(checked);
              }}
            />
          </ExportSetting>
        )}
        <ExportSetting
          label={t("imageExportDialog.label.withBackground")}
          name="exportBackgroundSwitch"
        >
          <Switch
            name="exportBackgroundSwitch"
            checked={exportWithBackground}
            onChange={(checked) => {
              setExportWithBackground(checked);
              actionManager.executeAction(
                actionChangeExportBackground,
                "ui",
                checked,
              );
            }}
          />
        </ExportSetting>
        <ExportSetting
          label={t("imageExportDialog.label.darkMode")}
          name="exportDarkModeSwitch"
        >
          <Switch
            name="exportDarkModeSwitch"
            checked={exportWithDarkMode}
            onChange={(checked) => {
              actionManager.executeAction(
                actionExportWithDarkMode,
                "ui",
                checked,
              );
            }}
          />
        </ExportSetting>
        <ExportSetting
          label={t("imageExportDialog.label.embedScene")}
          tooltip={t("imageExportDialog.tooltip.embedScene")}
          name="exportEmbedSwitch"
        >
          <Switch
            name="exportEmbedSwitch"
            checked={embedScene}
            onChange={(checked) => {
              setEmbedScene(checked);
              actionManager.executeAction(
                actionChangeExportEmbedScene,
                "ui",
                checked,
              );
            }}
          />
        </ExportSetting>
        <ExportSetting
          label={t("imageExportDialog.label.scale")}
          name="exportScale"
        >
          <RadioGroup
            name="exportScale"
            value={exportScale}
            onChange={(scale) => {
              setExportScale(scale);
              actionManager.executeAction(actionChangeExportScale, "ui", scale);
            }}
            choices={EXPORT_SCALES.map((scale) => ({
              value: scale,
              label: `${scale}\u00d7`,
            }))}
          />
        </ExportSetting>

        <div className="ImageExportModal__settings__buttons">
          <FilledButton
            className="ImageExportModal__settings__buttons__button"
            label={t("imageExportDialog.title.exportToPng")}
            disabled={!pageIds.length}
            onClick={() => exportToFile(EXPORT_IMAGE_TYPES.png)}
            icon={downloadIcon}
          >
            {t("imageExportDialog.button.exportToPng")}
          </FilledButton>
          <FilledButton
            className="ImageExportModal__settings__buttons__button"
            label={t("imageExportDialog.title.exportToSvg")}
            disabled={!pageIds.length}
            onClick={() => exportToFile(EXPORT_IMAGE_TYPES.svg)}
            icon={downloadIcon}
          >
            {t("imageExportDialog.button.exportToSvg")}
          </FilledButton>
          {(probablySupportsClipboardBlob || isFirefox) && (
            <FilledButton
              className="ImageExportModal__settings__buttons__button"
              label={t("imageExportDialog.title.copyPngToClipboard")}
              status={copyStatus}
              disabled={pageIds.length !== 1}
              onClick={async () => {
                await onExportImage(
                  EXPORT_IMAGE_TYPES.clipboard,
                  exportedElements,
                  {
                    exportingFrame,
                    page: exportedPage,
                  },
                );
                onCopy();
              }}
              icon={copyIcon}
            >
              {t("imageExportDialog.button.copyPngToClipboard")}
            </FilledButton>
          )}
        </div>
      </div>
    </div>
  );
};

type ExportSettingProps = {
  label: string;
  children: React.ReactNode;
  tooltip?: string;
  name?: string;
};

const ExportSetting = ({
  label,
  children,
  tooltip,
  name,
}: ExportSettingProps) => {
  return (
    <div className="ImageExportModal__settings__setting" title={label}>
      <label
        htmlFor={name}
        className="ImageExportModal__settings__setting__label"
      >
        {label}
        {tooltip && (
          <Tooltip label={tooltip} long={true}>
            {helpIcon}
          </Tooltip>
        )}
      </label>
      <div className="ImageExportModal__settings__setting__content">
        {children}
      </div>
    </div>
  );
};

export const ImageExportDialog = ({
  elements,
  appState,
  files,
  actionManager,
  onExportImage,
  onCloseRequest,
  name,
  setToast,
}: {
  appState: UIAppState;
  elements: readonly NonDeletedExcalidrawElement[];
  files: BinaryFiles;
  actionManager: ActionManager;
  onExportImage: AppClassProperties["onExportImage"];
  onCloseRequest: () => void;
  name: string;
  setToast: (toast: { message: string } | null) => void;
}) => {
  const app = useApp();
  // we need to take a snapshot so that the exported state can't be modified
  // while the dialog is open
  const [{ appStateSnapshot, elementsSnapshot, pagesSnapshot, activePageId }] =
    useState(() => {
      return {
        pagesSnapshot: app.getPages(),
        activePageId: app.getActivePageId(),
        appStateSnapshot: {
          ...cloneJSON(appState),
          // Maps/Sets don't survive JSON cloning. The preview needs them to
          // draw in this client's layer order (#82); without them it throws,
          // and the preview retries endlessly, freezing the editor.
          collaborators: appState.collaborators,
          collaboratorDirectory: appState.collaboratorDirectory,
          hiddenCollaboratorIds: appState.hiddenCollaboratorIds,
        },
        elementsSnapshot: cloneJSON(elements),
      };
    });

  return (
    <Dialog onCloseRequest={onCloseRequest} size="wide" title={false}>
      <ImageExportModal
        pagesSnapshot={pagesSnapshot}
        activePageId={activePageId}
        elementsSnapshot={elementsSnapshot}
        appStateSnapshot={appStateSnapshot}
        files={files}
        actionManager={actionManager}
        onExportImage={onExportImage}
        name={name}
        exportWithDarkMode={appState.exportWithDarkMode}
        setToast={setToast}
      />
    </Dialog>
  );
};
