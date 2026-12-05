/* ==========================================================================
   PRODUCT IMPORT — EXCEL READER (2026-12-05, Phase 13)
   Reads the products sheet in the browser and turns each row into
   { row, name, category, brand, model, unitMeasure, supplier, unitCost,
     openingStock, packSize, minOrderQty, variants }.
   The server checks every row (suppliers, duplicates, numbers) and shows a
   preview before anything is saved. Same pattern as utils/pastSalesImport.js.
   ========================================================================== */

import { saveWorkbookFile } from './exportReportWorkbook';

/* Column headings the reader understands (case and extra spaces ignored). */
const COLUMNS = {
  name: /^(product(\s*name)?|item(\s*name)?|name|description|item\s*description)$/,
  category: /^(category|type|product\s*category|group)$/,
  brand: /^(brand|make|manufacturer)$/,
  model: /^(model|model\s*(no\.?|number)|part\s*(no\.?|number))$/,
  unitMeasure: /^(unit|unit\s*of\s*measure|unit\s*measure|uom|measure)$/,
  supplier: /^(supplier|supplier\s*name|vendor|source)$/,
  unitCost: /^(unit\s*cost|cost|buying\s*price|purchase\s*price|cost\s*price|unit\s*price|price)$/,
  openingStock: /^(opening\s*stock|stock|stock\s*on\s*hand|on\s*hand|qty|quantity|current\s*stock|starting\s*stock|beginning\s*stock)$/,
  packSize: /^(pack\s*size|case\s*size|units?\s*per\s*(pack|case|box))$/,
  minOrderQty: /^(supplier\s*minimum|minimum\s*order|min\.?\s*order(\s*qty)?|moq)$/,
  variants: /^(variants?|sizes?|colou?rs?|options?|designs?)$/,
};

export const PRODUCT_TEMPLATE_HEADERS = [
  'Product Name', 'Category', 'Brand', 'Model', 'Unit', 'Supplier', 'Unit Cost', 'Opening Stock', 'Pack Size', 'Supplier Minimum', 'Variants',
];

const normalizeHeader = (value) => String(value ?? '')
  .replace(/\s+/g, ' ')
  .replace(/[:*]+$/, '')
  .replace(/\(.*\)$/, '')   // "Unit Cost (₱)" → "unit cost"
  .trim()
  .toLowerCase();

const cellText = (value) => {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value).trim();
  return text === '' ? null : text;
};

/** Find the header row (first row, within the first 15, with a product name column). */
function findHeaderRow(grid) {
  for (let index = 0; index < Math.min(grid.length, 15); index += 1) {
    const headers = (grid[index] || []).map(normalizeHeader);
    if (headers.some((h) => COLUMNS.name.test(h))) return index;
  }
  return -1;
}

/** Convert the first sheet's cells into import rows. Returns { rows, notes, columns }. */
export function productRowsFromGrid(grid, firstRowNumber = 1) {
  const headerIndex = findHeaderRow(grid);
  if (headerIndex < 0) {
    return { rows: [], columns: [], notes: ['Could not find a "Product Name" column in the first 15 rows. Use the template headings.'] };
  }
  const headers = (grid[headerIndex] || []).map(normalizeHeader);
  const found = {};
  Object.entries(COLUMNS).forEach(([key, pattern]) => {
    const index = headers.findIndex((h, i) => pattern.test(h) && !Object.values(found).includes(i));
    if (index >= 0) found[key] = index;
  });

  const rows = [];
  grid.slice(headerIndex + 1).forEach((cells = [], offset) => {
    const row = { row: firstRowNumber + headerIndex + offset + 1 };
    Object.entries(found).forEach(([key, index]) => { row[key] = cellText(cells[index]); });
    const hasAnything = Object.keys(found).some((key) => row[key] !== null && row[key] !== undefined);
    if (hasAnything) rows.push(row);
  });

  const names = { name: 'Product Name', category: 'Category', brand: 'Brand', model: 'Model', unitMeasure: 'Unit', supplier: 'Supplier', unitCost: 'Unit Cost', openingStock: 'Opening Stock', packSize: 'Pack Size', minOrderQty: 'Supplier Minimum', variants: 'Variants' };
  const columns = Object.keys(found).map((key) => names[key]);
  return { rows, columns, notes: [`Columns found: ${columns.join(', ')}.`] };
}

/** Read an uploaded File with the xlsx library (first sheet only). */
export async function readProductFile(XLSX, file) {
  const buffer = await file.arrayBuffer();
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) return { rows: [], columns: [], notes: ['The file has no sheets.'] };
  const sheet = workbook.Sheets[sheetName];
  // Keep blank rows so every reported row number matches the row in Excel.
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: null, blankrows: true });
  const firstRowNumber = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']).s.r + 1 : 1;
  return productRowsFromGrid(grid, firstRowNumber);
}

/** Download an empty template + an Instructions sheet. Suppliers already saved are listed there. */
export function downloadProductTemplate(XLSX, supplierNames = []) {
  const header = PRODUCT_TEMPLATE_HEADERS;
  const sheet = XLSX.utils.aoa_to_sheet([header]);
  sheet['!cols'] = [{ wch: 34 }, { wch: 16 }, { wch: 14 }, { wch: 12 }, { wch: 9 }, { wch: 22 }, { wch: 11 }, { wch: 14 }, { wch: 10 }, { wch: 16 }, { wch: 22 }];
  sheet['!rows'] = [{ hpt: 24 }];
  const font = { name: 'Arial', sz: 10 };
  const thin = { style: 'thin', color: { rgb: 'D0D7E2' } };
  const box = { top: thin, bottom: thin, left: thin, right: thin };
  header.forEach((_, column) => {
    const address = XLSX.utils.encode_cell({ r: 0, c: column });
    sheet[address].s = {
      font: { ...font, bold: true, color: { rgb: 'FFFFFF' } },
      fill: { fgColor: { rgb: column === 0 ? '8A2D2D' : '1A2A4A' } },   // red = required
      alignment: { horizontal: column < 2 ? 'left' : 'center', vertical: 'center' },
      border: box,
    };
  });

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Products');
  const guideRows = [
    ['How to fill this template'],
    [''],
    ['1. One row per product. Only "Product Name" (red heading) is required; leave any other cell blank if you don\'t know it.'],
    ['2. Example row: Sample Piano Key Set | Piano Parts | Yamaha | K-88 | set | (a saved supplier) | 12.50 | 20 | 6 | (blank) | White, Black'],
    ['3. Supplier must be the name of a supplier already saved in Products & Suppliers → Suppliers (capital letters don\'t matter). Add new suppliers there first.'],
    ['4. Opening Stock = units on hand today. It is saved as a Stock In dated today at the Unit Cost, so reports and inventory value stay correct.'],
    ['5. Variants: separate with commas, e.g. "Red, Blue, Large".'],
    ['6. A product that matches a saved product on name, category, brand, model, unit and supplier is skipped (no duplicates).'],
    ['7. In Products & Suppliers click Import, choose this file, check the preview, then import. Nothing is saved before you confirm.'],
    [''],
    ['Suppliers already saved:'],
    ...(supplierNames.length ? supplierNames.map((name) => [name]) : [['(none yet)']]),
  ];
  const guide = XLSX.utils.aoa_to_sheet(guideRows);
  guide['!cols'] = [{ wch: 110 }];
  const setGuide = (address, style) => { if (guide[address]) guide[address].s = style; };
  setGuide('A1', { font: { name: 'Arial', sz: 13, bold: true, color: { rgb: '1A2A4A' } } });
  setGuide('A11', { font: { ...font, bold: true } });
  XLSX.utils.book_append_sheet(workbook, guide, 'Instructions');

  saveWorkbookFile(XLSX, workbook, `product-import-template-${new Date().toISOString().slice(0, 10)}.xlsx`, [
    { freezeRows: 1, freezeCols: 1 },
    { hideGrid: true },
  ]);
}
