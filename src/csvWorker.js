async function* csvRecords(file) {
  const reader = file.stream().getReader();
  const decoder = new TextDecoder("utf-8");
  let text = "";
  let field = "";
  let row = [];
  let inQuotes = false;
  let sawAny = false;

  while (true) {
    const { value, done } = await reader.read();
    text += done ? decoder.decode() : decoder.decode(value, { stream: true });
    let index = 0;

    while (index < text.length) {
      const char = text[index];
      sawAny = true;

      if (inQuotes) {
        if (char === '"') {
          if (text[index + 1] === '"') {
            field += '"';
            index += 2;
            continue;
          }
          inQuotes = false;
        } else {
          field += char;
        }
      } else if (char === '"') {
        inQuotes = true;
      } else if (char === ",") {
        row.push(field);
        field = "";
      } else if (char === "\n") {
        row.push(field);
        field = "";
        const output = row;
        row = [];
        yield output;
      } else if (char !== "\r") {
        field += char;
      }

      index += 1;
    }

    text = "";
    if (done) break;
  }

  if (sawAny && (field.length || row.length)) {
    row.push(field);
    yield row;
  }
}

async function readHeader(file) {
  for await (const row of csvRecords(file)) {
    return row.map((column, index) => (index === 0 ? column.replace(/^\uFEFF/, "") : column));
  }
  throw new Error(`${file.name} is empty.`);
}

function keyFor(row, indexes) {
  return JSON.stringify(indexes.map((index) => row[index] ?? ""));
}

function fnv1aHash(values) {
  let hash = 2166136261;
  for (const value of values) {
    const text = String(value ?? "");
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    hash ^= 31;
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(headers.map((header) => csvEscape(row[header])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function rowObject(headers, row) {
  const output = {};
  headers.forEach((header, index) => {
    output[header] = row[index] ?? "";
  });
  return output;
}

function keyObject(keyColumns, keyText) {
  const values = JSON.parse(keyText);
  const output = {};
  keyColumns.forEach((column, index) => {
    output[column] = values[index] ?? "";
  });
  return output;
}

async function compareCsv({ oldFile, newFile, keyColumns, ignoredColumns }) {
  const oldHeader = await readHeader(oldFile);
  const newHeader = await readHeader(newFile);
  const oldIndexes = new Map(oldHeader.map((column, index) => [column, index]));
  const newIndexes = new Map(newHeader.map((column, index) => [column, index]));
  const ignored = new Set(ignoredColumns);
  const keys = new Set(keyColumns);
  const compareColumns = oldHeader.filter((column) => newIndexes.has(column) && !ignored.has(column) && !keys.has(column));
  const keyOldIndexes = keyColumns.map((column) => oldIndexes.get(column));
  const keyNewIndexes = keyColumns.map((column) => newIndexes.get(column));
  const compareOldIndexes = compareColumns.map((column) => oldIndexes.get(column));
  const compareNewIndexes = compareColumns.map((column) => newIndexes.get(column));

  if (keyOldIndexes.some((index) => index === undefined) || keyNewIndexes.some((index) => index === undefined)) {
    throw new Error("One or more selected key columns are missing from a file.");
  }

  const oldRows = new Map();
  const duplicateCounts = new Map();
  let oldCount = 0;
  let newCount = 0;

  let first = true;
  for await (const row of csvRecords(oldFile)) {
    if (first) {
      first = false;
      continue;
    }
    oldCount += 1;
    const key = keyFor(row, keyOldIndexes);
    const oldDuplicateCount = duplicateCounts.get(`Old:${key}`) ?? 0;
    if (oldRows.has(key)) {
      duplicateCounts.set(`Old:${key}`, oldDuplicateCount + 1);
      oldRows.get(key).duplicate = true;
      continue;
    }
    const values = compareOldIndexes.map((index) => row[index] ?? "");
    oldRows.set(key, {
      values,
      row: rowObject(compareColumns, values),
      hash: fnv1aHash(values),
      seen: false,
      duplicate: false,
    });
  }

  const addedRows = [];
  const removedRows = [];
  const changedCells = [];
  const newSeen = new Set();
  const duplicates = [];
  let changedRows = 0;

  first = true;
  for await (const row of csvRecords(newFile)) {
    if (first) {
      first = false;
      continue;
    }
    newCount += 1;
    const key = keyFor(row, keyNewIndexes);
    const newValues = compareNewIndexes.map((index) => row[index] ?? "");
    const newRow = rowObject(compareColumns, newValues);

    if (newSeen.has(key)) {
      duplicateCounts.set(`New:${key}`, (duplicateCounts.get(`New:${key}`) ?? 0) + 1);
      continue;
    }
    newSeen.add(key);

    const old = oldRows.get(key);
    if (!old) {
      addedRows.push({ ...keyObject(keyColumns, key), ...newRow });
      continue;
    }

    old.seen = true;
    if (old.hash !== fnv1aHash(newValues)) {
      changedRows += 1;
      compareColumns.forEach((column, index) => {
        const oldValue = old.values[index] ?? "";
        const newValue = newValues[index] ?? "";
        if (oldValue !== newValue) {
          changedCells.push({
            ...keyObject(keyColumns, key),
            Column: column,
            "Old value": oldValue,
            "New value": newValue,
          });
        }
      });
    }
  }

  for (const [key, old] of oldRows.entries()) {
    if (!old.seen && !old.duplicate) {
      removedRows.push({ ...keyObject(keyColumns, key), ...old.row });
    }
  }

  for (const [compoundKey, count] of duplicateCounts.entries()) {
    const separator = compoundKey.indexOf(":");
    const side = compoundKey.slice(0, separator);
    const key = compoundKey.slice(separator + 1);
    duplicates.push({ Side: side, ...keyObject(keyColumns, key), Count: count + 1 });
  }

  const changedHeaders = [...keyColumns, "Column", "Old value", "New value"];
  const rowHeaders = [...keyColumns, ...compareColumns];
  const duplicateHeaders = ["Side", ...keyColumns, "Count"];

  return {
    summary: {
      oldFile: oldFile.name,
      newFile: newFile.name,
      oldRows: oldCount,
      newRows: newCount,
      addedRows: addedRows.length,
      removedRows: removedRows.length,
      changedRows,
      changedCells: changedCells.length,
      duplicateKeys: duplicates.length,
      keyColumns,
      compareColumns,
    },
    preview: {
      changedCells: changedCells.slice(0, 500),
      addedRows: addedRows.slice(0, 500),
      removedRows: removedRows.slice(0, 500),
      duplicates: duplicates.slice(0, 500),
    },
    downloads: {
      changedCells: toCsv(changedHeaders, changedCells),
      addedRows: toCsv(rowHeaders, addedRows),
      removedRows: toCsv(rowHeaders, removedRows),
      duplicates: toCsv(duplicateHeaders, duplicates),
    },
  };
}

self.addEventListener("message", async (event) => {
  const { id, type, payload } = event.data;
  try {
    const data = type === "header" ? await readHeader(payload.file) : await compareCsv(payload);
    self.postMessage({ id, ok: true, data });
  } catch (error) {
    self.postMessage({ id, ok: false, error: error.message || String(error) });
  }
});
