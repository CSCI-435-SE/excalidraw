import { t } from "../i18n";
import { getPageLabel } from "../pages";

import { PageRangeSelect } from "./PageRangeSelect";
import { RadioGroup } from "./RadioGroup";

import "./PageExportSelect.scss";

import type { DrawingPage } from "../pages";

export type PageExportSelection = Readonly<{
  mode: "current" | "all" | "selected";
  /** the pages ticked in "selected" mode, kept while in another mode */
  pageIds: readonly string[];
}>;

/** The ids of the pages the selection stands for, in page order. */
export const getPageIdsToExport = (
  { mode, pageIds }: PageExportSelection,
  pages: readonly DrawingPage[],
  activePageId: string,
): string[] =>
  pages
    .map((page) => page.id)
    .filter(
      (id) =>
        mode === "all" ||
        (mode === "current" ? id === activePageId : pageIds.includes(id)),
    );

/** Picks which pages to export (#164). Hidden for single-page drawings. */
export const PageExportSelect = ({
  pages,
  selection,
  onChange,
}: {
  pages: readonly DrawingPage[];
  selection: PageExportSelection;
  onChange: (selection: PageExportSelection) => void;
}) => {
  if (pages.length < 2) {
    return null;
  }
  const { mode, pageIds } = selection;

  return (
    <fieldset className="page-export-select">
      <legend>{t("exportPages.legend")}</legend>
      <RadioGroup<PageExportSelection["mode"]>
        name="exportPages"
        value={mode}
        onChange={(mode) => onChange({ ...selection, mode })}
        choices={[
          {
            value: "current",
            label: t("exportPages.current"),
            ariaLabel: t("exportPages.currentLabel"),
          },
          {
            value: "all",
            label: t("exportPages.all"),
            ariaLabel: t("exportPages.allLabel"),
          },
          {
            value: "selected",
            label: t("exportPages.selected"),
            ariaLabel: t("exportPages.selectedLabel"),
          },
        ]}
      />
      {mode === "selected" && (
        <>
          <div className="page-export-select__list">
            {pages.map((page, index) => (
              <label key={page.id} className="page-export-select__page">
                <input
                  type="checkbox"
                  checked={pageIds.includes(page.id)}
                  onChange={(event) =>
                    onChange({
                      mode,
                      pageIds: event.target.checked
                        ? [...pageIds, page.id]
                        : pageIds.filter((id) => id !== page.id),
                    })
                  }
                />
                {/* the number is what the range field below refers to */}
                <span>{`${index + 1}. ${getPageLabel(page)}`}</span>
              </label>
            ))}
          </div>
          <PageRangeSelect
            pages={pages}
            onSelect={(pageIds) => onChange({ mode, pageIds })}
          />
        </>
      )}
    </fieldset>
  );
};
