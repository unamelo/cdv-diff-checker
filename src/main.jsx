import React, { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const worker = new Worker(new URL("./csvWorker.js", import.meta.url), { type: "module" });

const initialSummary = {
  oldRows: "-",
  newRows: "-",
  addedRows: "-",
  removedRows: "-",
  changedRows: "-",
  changedCells: "-",
  duplicateKeys: "-",
};

function App() {
  const [files, setFiles] = useState({ oldFile: null, newFile: null });
  const [headers, setHeaders] = useState({ oldHeader: [], newHeader: [] });
  const [keyColumns, setKeyColumns] = useState([]);
  const [ignoredColumns, setIgnoredColumns] = useState([]);
  const [status, setStatus] = useState({ tone: "idle", text: "Select two CSV files to begin." });
  const [isComparing, setIsComparing] = useState(false);
  const [result, setResult] = useState(null);
  const [activeTab, setActiveTab] = useState("changedCells");
  const [resetSerial, setResetSerial] = useState(0);
  const workerRequestId = useRef(0);
  const pendingRequests = useRef(new Map());
  const fileLoadTokens = useRef({ oldFile: 0, newFile: 0 });
  const compareToken = useRef(0);

  useEffect(() => {
    const handleMessage = (event) => {
      const { id, ok, data, error } = event.data;
      const request = pendingRequests.current.get(id);
      if (!request) return;
      pendingRequests.current.delete(id);
      ok ? request.resolve(data) : request.reject(new Error(error));
    };

    worker.addEventListener("message", handleMessage);
    return () => worker.removeEventListener("message", handleMessage);
  }, []);

  const callWorker = useCallback((type, payload) => {
    workerRequestId.current += 1;
    const id = workerRequestId.current;
    worker.postMessage({ id, type, payload });
    return new Promise((resolve, reject) => {
      pendingRequests.current.set(id, { resolve, reject });
    });
  }, []);

  const commonColumns = useMemo(
    () => headers.oldHeader.filter((column) => headers.newHeader.includes(column)),
    [headers.oldHeader, headers.newHeader],
  );

  const selectedFileCount = Number(Boolean(files.oldFile)) + Number(Boolean(files.newFile));
  const keyColumnMeta = keyColumns.length === 1 ? "1 key column" : `${keyColumns.length} key columns`;

  useEffect(() => {
    const guessed = guessKeyColumns(commonColumns);
    setKeyColumns(guessed);
    setIgnoredColumns([]);
  }, [commonColumns]);

  const loadFile = useCallback(
    async (side, file) => {
      compareToken.current += 1;
      fileLoadTokens.current[side] += 1;
      const token = fileLoadTokens.current[side];
      setIsComparing(false);
      setFiles((current) => ({ ...current, [side]: null }));
      setHeaders((current) => ({
        ...current,
        [side === "oldFile" ? "oldHeader" : "newHeader"]: [],
      }));
      setResult(null);
      setStatus({ tone: "working", text: `Reading ${side === "oldFile" ? "old" : "new"} CSV header.` });
      try {
        const header = await callWorker("header", { file });
        if (fileLoadTokens.current[side] !== token) return;
        setFiles((current) => ({ ...current, [side]: file }));
        setHeaders((current) => ({
          ...current,
          [side === "oldFile" ? "oldHeader" : "newHeader"]: header,
        }));
        setResult(null);
        setStatus({ tone: "ready", text: "Headers loaded. Confirm the row key, then compare." });
      } catch (error) {
        if (fileLoadTokens.current[side] !== token) return;
        setStatus({ tone: "error", text: error.message });
      }
    },
    [callWorker],
  );

  const canCompare = Boolean(files.oldFile && files.newFile && keyColumns.length && !isComparing);

  const compare = useCallback(async () => {
    if (!canCompare) return;
    compareToken.current += 1;
    const token = compareToken.current;
    setIsComparing(true);
    setStatus({ tone: "working", text: "Comparing rows locally in your browser." });
    try {
      const nextResult = await callWorker("compare", {
        oldFile: files.oldFile,
        newFile: files.newFile,
        keyColumns,
        ignoredColumns,
      });
      if (compareToken.current !== token) return;
      startTransition(() => {
        setResult(nextResult);
        setActiveTab("changedCells");
      });
      const duplicateText = nextResult.summary.duplicateKeys
        ? ` ${formatNumber(nextResult.summary.duplicateKeys)} duplicate keys need review.`
        : "";
      setStatus({ tone: "done", text: `Comparison complete.${duplicateText}` });
    } catch (error) {
      if (compareToken.current !== token) return;
      setStatus({ tone: "error", text: error.message });
    } finally {
      if (compareToken.current === token) {
        setIsComparing(false);
      }
    }
  }, [callWorker, canCompare, files.newFile, files.oldFile, ignoredColumns, keyColumns]);

  const loadSample = useCallback(async () => {
    const oldCsv = "id,student,course,status,fee\n1001,Ana,EDU101,Active,120\n1002,Ben,EDU104,Active,120\n1003,Cia,EDU107,Withdrawn,90\n";
    const newCsv = "id,student,course,status,fee\n1001,Ana,EDU101,Active,150\n1003,Cia,EDU107,Completed,90\n1004,Dee,EDU109,Active,120\n";
    await loadFile("oldFile", new File([oldCsv], "old-sample.csv", { type: "text/csv" }));
    await loadFile("newFile", new File([newCsv], "new-sample.csv", { type: "text/csv" }));
  }, [loadFile]);

  const reset = useCallback(() => {
    compareToken.current += 1;
    fileLoadTokens.current.oldFile += 1;
    fileLoadTokens.current.newFile += 1;
    setIsComparing(false);
    setFiles({ oldFile: null, newFile: null });
    setHeaders({ oldHeader: [], newHeader: [] });
    setKeyColumns([]);
    setIgnoredColumns([]);
    setResult(null);
    setResetSerial((current) => current + 1);
    setStatus({ tone: "idle", text: "Select two CSV files to begin." });
  }, []);

  const summary = result?.summary ?? initialSummary;
  const previewRows = result?.preview?.[activeTab] ?? [];
  const tableColumns = getTableColumns(activeTab, result?.summary);
  const resultContext = getResultContext(activeTab, result?.summary);
  const activeTotal = getActiveTotal(activeTab, result?.summary);

  return (
    <main className="app-shell">
      <Header onLoadSample={loadSample} onReset={reset} />

      <section className="workbench" aria-label="CSV comparison setup">
        <div className="upload-panel">
          <PanelHeader
            eyebrow="Files"
            title="Upload the two CSV exports"
            meta={`${selectedFileCount}/2 selected`}
          />
          <div className="file-grid">
            <FilePicker
              key={`old-${resetSerial}`}
              label="Old file"
              file={files.oldFile}
              header={headers.oldHeader}
              onFile={(file) => loadFile("oldFile", file)}
            />
            <FilePicker
              key={`new-${resetSerial}`}
              label="New file"
              file={files.newFile}
              header={headers.newHeader}
              onFile={(file) => loadFile("newFile", file)}
            />
          </div>
        </div>

        <div className="match-panel">
          <PanelHeader
            eyebrow="Match"
            title="Choose how rows line up"
            meta={keyColumns.length ? keyColumnMeta : "No key selected"}
          />
          <ColumnSelector
            title="Row key"
            help="Pick the columns that identify the same row in both files."
            columns={commonColumns}
            selectedColumns={keyColumns}
            onChange={setKeyColumns}
            emptyText="Shared columns appear here after both files are selected."
          />
          <ColumnSelector
            title="Ignore"
            help="Exclude fields such as generated timestamps or fields you do not care about."
            columns={commonColumns.filter((column) => !keyColumns.includes(column))}
            selectedColumns={ignoredColumns}
            onChange={setIgnoredColumns}
            compact
            emptyText="No optional columns yet."
          />
          <div className="compare-row">
            <button className="button primary" type="button" disabled={!canCompare} onClick={compare}>
              {isComparing ? "Comparing…" : "Compare files"}
            </button>
            <StatusPill status={status} />
          </div>
        </div>
      </section>

      <section className="audit-strip" aria-label="Comparison summary">
        <Metric label="Old file" value={summary.oldRows} hint={fileName(summary.oldFile)} />
        <Metric label="New file" value={summary.newRows} hint={fileName(summary.newFile)} />
        <Metric label="Only in new" value={summary.addedRows} hint="not in old file" tone="good" />
        <Metric label="Missing in new" value={summary.removedRows} hint="only in old file" tone="warn" />
        <Metric label="Changed rows" value={summary.changedRows} hint="same key, different data" tone="info" />
        <Metric label="Changed cells" value={summary.changedCells} hint="cell-level changes" tone="info" />
      </section>

      <section className="results-layout" aria-label="Comparison results">
        <aside className="result-sidebar">
          <div>
            <p className="rail-label">Review</p>
            <h2>Diff rows</h2>
          </div>
          <Tabs activeTab={activeTab} result={result} onChange={setActiveTab} />
          <Downloads result={result} />
        </aside>

        <div className="result-workspace">
          <ResultContext context={resultContext} rowCount={activeTotal} previewCount={previewRows.length} />
          <ResultsTable columns={tableColumns} rows={previewRows} />
        </div>
      </section>
    </main>
  );
}

function Header({ onLoadSample, onReset }) {
  return (
    <header className="app-header">
      <div>
        <p className="product-kicker">Browser-only CSV review</p>
        <h1>CSV Diff Checker</h1>
        <p className="header-copy">Upload two exports, choose the row key, then review what changed, what is only in the new file, and what is missing from it.</p>
      </div>
      <div className="header-actions">
        <span className="privacy-badge">Local files never leave this browser</span>
        <button className="button secondary" type="button" onClick={onLoadSample}>
          Try sample
        </button>
        <button className="button ghost" type="button" onClick={onReset}>
          Reset
        </button>
      </div>
    </header>
  );
}

function PanelHeader({ eyebrow, title, meta }) {
  return (
    <div className="panel-header">
      <div>
        <p>{eyebrow}</p>
        <h2>{title}</h2>
      </div>
      <span>{meta}</span>
    </div>
  );
}

function FilePicker({ label, file, header, onFile }) {
  const inputRef = useRef(null);
  const [dragging, setDragging] = useState(false);

  const handleFiles = useCallback(
    (fileList) => {
      const [nextFile] = fileList;
      if (nextFile) onFile(nextFile);
    },
    [onFile],
  );

  return (
    <div
      className={`file-picker ${file ? "has-file" : ""} ${dragging ? "is-dragging" : ""}`}
      onDragEnter={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        handleFiles(event.dataTransfer.files);
      }}
    >
      <div className="file-copy">
        <span className="file-label">{label}</span>
        <strong>{file?.name ?? "Drop CSV here"}</strong>
        <small>
          {file ? `${formatBytes(file.size)} · ${formatNumber(header.length)} columns` : "or browse from your computer"}
        </small>
      </div>
      <button className="button secondary" type="button" onClick={() => inputRef.current?.click()}>
        Browse
      </button>
      <input
        ref={inputRef}
        className="file-input-hidden"
        type="file"
        name={`${label.toLowerCase().replaceAll(" ", "-")}-csv`}
        tabIndex={-1}
        accept=".csv,text/csv"
        aria-label={`Choose ${label.toLowerCase()} CSV`}
        onChange={(event) => handleFiles(event.target.files)}
      />
    </div>
  );
}

function ColumnSelector({ title, help, columns, selectedColumns, onChange, compact = false, emptyText }) {
  const selected = useMemo(() => new Set(selectedColumns), [selectedColumns]);

  const toggle = useCallback(
    (column) => {
      const next = selected.has(column)
        ? selectedColumns.filter((item) => item !== column)
        : [...selectedColumns, column];
      onChange(next);
    },
    [onChange, selected, selectedColumns],
  );

  return (
    <fieldset className={`column-selector ${compact ? "compact" : ""}`}>
      <div className="selector-heading">
        <legend>{title}</legend>
        <span>{selectedColumns.length ? `${selectedColumns.length} selected` : "None selected"}</span>
      </div>
      <p>{help}</p>
      {columns.length ? (
        <div className="column-grid">
          {columns.map((column) => (
            <label className={selected.has(column) ? "column-chip selected" : "column-chip"} key={column}>
              <input
                type="checkbox"
                checked={selected.has(column)}
                onChange={() => toggle(column)}
              />
              <span>{column}</span>
            </label>
          ))}
        </div>
      ) : (
        <div className="empty-note">{emptyText}</div>
      )}
    </fieldset>
  );
}

function StatusPill({ status }) {
  return (
    <p className={`status-pill ${status.tone}`} aria-live="polite">
      {status.text}
    </p>
  );
}

function Metric({ label, value, hint, tone = "neutral" }) {
  return (
    <article className={`metric ${tone}`}>
      <span>{label}</span>
      <strong>{formatNumber(value)}</strong>
      {hint ? <small title={hint}>{hint}</small> : null}
    </article>
  );
}

function Tabs({ activeTab, result, onChange }) {
  const counts = result?.summary ?? {};
  const tabs = [
    ["changedCells", "Changed cells", counts.changedCells, "Cell values that changed inside matched rows"],
    ["addedRows", "Only in new", counts.addedRows, "Rows found in the new file only"],
    ["removedRows", "Missing in new", counts.removedRows, "Rows found in the old file only"],
    ["duplicates", "Duplicate keys", counts.duplicateKeys, "Keys repeated in either file"],
  ];

  return (
    <div className="tabs" role="group" aria-label="Result type">
      {tabs.map(([id, label, count, help]) => (
        <button
          className={activeTab === id ? "tab active" : "tab"}
          type="button"
          aria-pressed={activeTab === id}
          aria-label={`${label}, ${formatNumber(count ?? 0)} results. ${help}`}
          key={id}
          onClick={() => onChange(id)}
        >
          <span>{label}</span>
          <strong>{formatNumber(count ?? 0)}</strong>
          <small>{help}</small>
        </button>
      ))}
    </div>
  );
}

function Downloads({ result }) {
  const links = useMemo(() => {
    if (!result) return [];
    return [
      ["changed_cells.csv", result.downloads.changedCells],
      ["only_in_new.csv", result.downloads.addedRows],
      ["missing_in_new.csv", result.downloads.removedRows],
      ["duplicate_keys.csv", result.downloads.duplicates],
    ].map(([name, content]) => {
      const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
      return { name, url };
    });
  }, [result]);

  useEffect(() => () => links.forEach((link) => URL.revokeObjectURL(link.url)), [links]);

  if (!result) return <span className="download-placeholder">Download files appear after comparison.</span>;

  return (
    <div className="download-group" aria-label="Download result CSVs">
      <p>Export</p>
      {links.map((link) => (
        <a className="button secondary" href={link.url} download={link.name} key={link.name}>
          {link.name}
        </a>
      ))}
    </div>
  );
}

function ResultContext({ context, rowCount, previewCount }) {
  if (!context) {
    return (
      <div className="result-context neutral">
        <div>
          <strong>No comparison yet</strong>
          <span>Upload both files and compare to preview the first 500 result rows here.</span>
        </div>
      </div>
    );
  }

  return (
    <div className={`result-context ${context.tone}`}>
      <div>
        <strong>{context.title}</strong>
        <span>{context.description}</span>
      </div>
      <p>
        Showing {formatNumber(previewCount)} of {formatNumber(rowCount)}
      </p>
    </div>
  );
}

function ResultsTable({ columns, rows }) {
  return (
    <div className="table-shell">
      <table>
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} title={column}>
                <span>{column}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((row, index) => (
              <tr key={`${JSON.stringify(row)}-${index}`}>
                {columns.map((column) => (
                  <td
                    className={column === "Old value" ? "old-value" : column === "New value" ? "new-value" : ""}
                    key={column}
                    title={row[column] ?? ""}
                  >
                    {row[column] ?? ""}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td className="empty-table" colSpan={columns.length}>
                No rows to show.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function guessKeyColumns(columns) {
  const names = new Set(columns);
  const candidates = [
    ["Provider Code", "Student Identification Code", "Qualification Code", "Course Code", "Course Start Date"],
    ["Provider Code", "Student Identification Code", "Course Code", "Course Start Date"],
    ["Provider Code", "Student Identification Code", "Qualification Code"],
    ["Provider Code", "Student Identification Code"],
    ["Provider Code", "Course Code", "Qualification Code"],
    ["Student Identification Code"],
    ["National Student Number"],
    ["id"],
    ["ID"],
  ];
  return candidates.find((candidate) => candidate.every((column) => names.has(column))) ?? [];
}

function getTableColumns(tab, summary) {
  if (!summary) return ["Result"];
  if (tab === "changedCells") return [...summary.keyColumns, "Column", "Old value", "New value"];
  if (tab === "duplicates") return ["Side", ...summary.keyColumns, "Count"];
  return [...summary.keyColumns, ...summary.compareColumns];
}

function getActiveTotal(tab, summary) {
  if (!summary) return 0;
  if (tab === "changedCells") return summary.changedCells;
  if (tab === "addedRows") return summary.addedRows;
  if (tab === "removedRows") return summary.removedRows;
  return summary.duplicateKeys;
}

function getResultContext(tab, summary) {
  if (!summary) return null;

  const oldFile = fileName(summary.oldFile);
  const newFile = fileName(summary.newFile);

  if (tab === "addedRows") {
    return {
      tone: "good",
      title: `Only in ${newFile}`,
      description: `Rows found in ${newFile} that were not found in ${oldFile}.`,
    };
  }

  if (tab === "removedRows") {
    return {
      tone: "warn",
      title: `Missing from ${newFile}`,
      description: `Rows found in ${oldFile} that were not found in ${newFile}.`,
    };
  }

  if (tab === "duplicates") {
    return {
      tone: "neutral",
      title: "Duplicate keys",
      description: "Repeated keys can make row matching ambiguous. Review these before relying on row-level differences.",
    };
  }

  return {
    tone: "info",
    title: "Changed in both files",
    description: `Rows with matching keys in ${oldFile} and ${newFile}, with at least one changed value.`,
  };
}

function fileName(value) {
  if (!value || value === "-") return "";
  return String(value).split(/[\\/]/).pop();
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function formatNumber(value) {
  if (value === "-" || value === undefined || value === null || value === "") return value ?? "";
  return new Intl.NumberFormat().format(Number(value));
}

createRoot(document.getElementById("root")).render(<App />);
