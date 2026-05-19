const state = {
  oldFile: null,
  newFile: null,
  oldHeader: [],
  newHeader: [],
  commonColumns: [],
  result: null,
  activeTab: "changed",
  urls: [],
};

const els = {
  oldFile: document.querySelector("#oldFile"),
  newFile: document.querySelector("#newFile"),
  oldName: document.querySelector("#oldName"),
  newName: document.querySelector("#newName"),
  oldMeta: document.querySelector("#oldMeta"),
  newMeta: document.querySelector("#newMeta"),
  oldDrop: document.querySelector("#oldDrop"),
  newDrop: document.querySelector("#newDrop"),
  keyColumns: document.querySelector("#keyColumns"),
  ignoreColumns: document.querySelector("#ignoreColumns"),
  compareBtn: document.querySelector("#compareBtn"),
  clearBtn: document.querySelector("#clearBtn"),
  status: document.querySelector("#status"),
  addedCount: document.querySelector("#addedCount"),
  removedCount: document.querySelector("#removedCount"),
  changedRowsCount: document.querySelector("#changedRowsCount"),
  changedCellsCount: document.querySelector("#changedCellsCount"),
  resultHead: document.querySelector("#resultHead"),
  resultBody: document.querySelector("#resultBody"),
  downloads: document.querySelector("#downloads"),
  tabs: [...document.querySelectorAll(".tab")],
};

const worker = new Worker("./csv-worker.js");
let requestId = 0;
const pending = new Map();

worker.addEventListener("message", (event) => {
  const { id, ok, data, error } = event.data;
  const request = pending.get(id);
  if (!request) return;
  pending.delete(id);
  ok ? request.resolve(data) : request.reject(new Error(error));
});

function callWorker(type, payload) {
  const id = ++requestId;
  worker.postMessage({ id, type, payload });
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function setStatus(message) {
  els.status.textContent = message;
}

function columnCheckbox(column, group, checked = false) {
  const label = document.createElement("label");
  const input = document.createElement("input");
  input.type = "checkbox";
  input.name = group;
  input.value = column;
  input.checked = checked;
  input.addEventListener("change", updateCompareState);
  label.append(input, document.createTextNode(column));
  return label;
}

function renderColumns() {
  state.commonColumns = state.oldHeader.filter((column) => state.newHeader.includes(column));
  els.keyColumns.textContent = "";
  els.ignoreColumns.textContent = "";

  if (!state.commonColumns.length) {
    els.keyColumns.textContent = state.oldFile && state.newFile ? "No shared columns found" : "Select two CSV files";
    updateCompareState();
    return;
  }

  const likelyKeys = guessKeyColumns(state.commonColumns);
  for (const column of state.commonColumns) {
    els.keyColumns.append(columnCheckbox(column, "key", likelyKeys.includes(column)));
    els.ignoreColumns.append(columnCheckbox(column, "ignore", false));
  }
  updateCompareState();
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
    ["Course Code"],
  ];
  return candidates.find((candidate) => candidate.every((column) => names.has(column))) || [];
}

function selectedValues(name) {
  return [...document.querySelectorAll(`input[name="${name}"]:checked`)].map((input) => input.value);
}

function updateCompareState() {
  const keyColumns = selectedValues("key");
  els.compareBtn.disabled = !(state.oldFile && state.newFile && keyColumns.length);
}

async function loadFile(side, file) {
  state[`${side}File`] = file;
  els[`${side}Name`].textContent = file.name;
  els[`${side}Meta`].textContent = formatBytes(file.size);
  setStatus(`Reading ${side} header`);
  state[`${side}Header`] = await callWorker("header", { file });
  renderColumns();
  setStatus(state.oldFile && state.newFile ? "Ready to compare" : "Waiting for files");
}

function bindFileInput(input, side) {
  input.addEventListener("change", async () => {
    const [file] = input.files;
    if (!file) return;
    try {
      await loadFile(side, file);
    } catch (error) {
      setStatus(error.message);
    }
  });
}

function bindDrop(zone, input, side) {
  ["dragenter", "dragover"].forEach((name) => {
    zone.addEventListener(name, (event) => {
      event.preventDefault();
      zone.classList.add("dragover");
    });
  });
  ["dragleave", "drop"].forEach((name) => {
    zone.addEventListener(name, () => zone.classList.remove("dragover"));
  });
  zone.addEventListener("drop", async (event) => {
    event.preventDefault();
    const [file] = event.dataTransfer.files;
    if (!file) return;
    input.files = event.dataTransfer.files;
    try {
      await loadFile(side, file);
    } catch (error) {
      setStatus(error.message);
    }
  });
}

async function compare() {
  const keyColumns = selectedValues("key");
  const ignoredColumns = selectedValues("ignore");
  setStatus("Comparing rows");
  els.compareBtn.disabled = true;
  try {
    state.result = await callWorker("compare", {
      oldFile: state.oldFile,
      newFile: state.newFile,
      keyColumns,
      ignoredColumns,
    });
    renderSummary();
    renderDownloads();
    renderResults();
    setStatus("Comparison complete");
  } catch (error) {
    setStatus(error.message);
  } finally {
    updateCompareState();
  }
}

function renderSummary() {
  const { summary } = state.result;
  els.addedCount.textContent = summary.addedRows;
  els.removedCount.textContent = summary.removedRows;
  els.changedRowsCount.textContent = summary.changedRows;
  els.changedCellsCount.textContent = summary.changedCells;
}

function downloadLink(filename, content) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  state.urls.push(url);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.className = "download";
  link.textContent = filename;
  return link;
}

function renderDownloads() {
  for (const url of state.urls) URL.revokeObjectURL(url);
  state.urls = [];
  els.downloads.textContent = "";
  const { downloads } = state.result;
  els.downloads.append(
    downloadLink("changed_cells.csv", downloads.changedCells),
    downloadLink("added_rows.csv", downloads.addedRows),
    downloadLink("removed_rows.csv", downloads.removedRows),
    downloadLink("duplicate_keys.csv", downloads.duplicates),
    downloadLink("summary.json", JSON.stringify(state.result.summary, null, 2)),
  );
}

function setTable(headers, rows, classNames = {}) {
  els.resultHead.textContent = "";
  els.resultBody.textContent = "";
  const headRow = document.createElement("tr");
  for (const header of headers) {
    const th = document.createElement("th");
    th.textContent = header;
    headRow.append(th);
  }
  els.resultHead.append(headRow);

  if (!rows.length) {
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = headers.length;
    cell.className = "muted";
    cell.textContent = "No rows";
    row.append(cell);
    els.resultBody.append(row);
    return;
  }

  for (const item of rows.slice(0, 500)) {
    const row = document.createElement("tr");
    for (const header of headers) {
      const cell = document.createElement("td");
      cell.textContent = item[header] ?? "";
      if (classNames[header]) cell.className = classNames[header];
      row.append(cell);
    }
    els.resultBody.append(row);
  }
}

function renderResults() {
  if (!state.result) return;
  const { preview, summary } = state.result;
  if (state.activeTab === "changed") {
    setTable(summary.keyColumns.concat(["Column", "Old value", "New value"]), preview.changedCells, {
      "Old value": "cell-old",
      "New value": "cell-new",
    });
  } else if (state.activeTab === "added") {
    setTable(summary.keyColumns.concat(summary.compareColumns), preview.addedRows);
  } else if (state.activeTab === "removed") {
    setTable(summary.keyColumns.concat(summary.compareColumns), preview.removedRows);
  } else {
    setTable(["Side", ...summary.keyColumns, "Count"], preview.duplicates);
  }
}

function clearAll() {
  state.oldFile = null;
  state.newFile = null;
  state.oldHeader = [];
  state.newHeader = [];
  state.result = null;
  els.oldFile.value = "";
  els.newFile.value = "";
  els.oldName.textContent = "Choose file";
  els.newName.textContent = "Choose file";
  els.oldMeta.textContent = "No file selected";
  els.newMeta.textContent = "No file selected";
  els.addedCount.textContent = "-";
  els.removedCount.textContent = "-";
  els.changedRowsCount.textContent = "-";
  els.changedCellsCount.textContent = "-";
  els.downloads.textContent = "";
  setTable(["Result"], []);
  renderColumns();
  setStatus("Waiting for files");
}

bindFileInput(els.oldFile, "old");
bindFileInput(els.newFile, "new");
bindDrop(els.oldDrop, els.oldFile, "old");
bindDrop(els.newDrop, els.newFile, "new");
els.compareBtn.addEventListener("click", compare);
els.clearBtn.addEventListener("click", clearAll);

for (const tab of els.tabs) {
  tab.addEventListener("click", () => {
    state.activeTab = tab.dataset.tab;
    els.tabs.forEach((item) => item.classList.toggle("active", item === tab));
    renderResults();
  });
}

renderColumns();

