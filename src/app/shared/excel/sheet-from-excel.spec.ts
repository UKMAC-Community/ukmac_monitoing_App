import { loadExcel, type ExcelJS } from './exceljs';
import { dateNumber, googleCachedValue, plainText } from './file-layout';
import { readExcelSheets } from './sheet-from-excel';

describe('a cell read as the text it shows', () => {
  it('reads a formula that works out to nothing as an empty cell (not "[object Object]")', () => {
    // As exceljs gives a formula with no result kept: `=IF(status="Applied", qty, "")` on a round not given yet.
    expect(plainText({ formula: 'IF(M2="Applied",F2,"")' } as ExcelJS.CellValue)).toEqual({ text: '', date: false });
    expect(plainText({ sharedFormula: 'H2' } as ExcelJS.CellValue)).toEqual({ text: '', date: false });
    expect(plainText({ formula: 'F2', result: 5 } as ExcelJS.CellValue)).toEqual({ text: '5', date: false });
  });

  it('gives the number a sheet keeps under a date: a quantity shown as a date by mistake', () => {
    expect(dateNumber(new Date(Date.UTC(1900, 0, 4)))).toBe(5);
    expect(dateNumber(new Date(Date.UTC(1899, 11, 31)))).toBe(1);
    // 0.35 of a day: 08:24 on day 0.
    expect(dateNumber(new Date(Date.UTC(1899, 11, 30, 8, 24)))).toBe(0.35);
    expect(dateNumber(new Date(Date.UTC(2026, 5, 16)))).toBe(46189);
    expect(dateNumber(new Date(NaN))).toBeNull();
    expect(plainText(new Date(Date.UTC(1900, 0, 4)))).toEqual({ text: '1900-01-04', date: true, number: 5 });
  });
});

describe('a workbook read tab by tab', () => {
  it('keeps the number under each date cell by its place, and reads an empty formula as empty', async () => {
    const Excel = await loadExcel();
    const book = new Excel.Workbook();
    const sheet = book.addWorksheet('Fertilizer');
    sheet.addRow(['block', 'planned_qty_std', 'applied_qty', 'item_status']);
    sheet.addRow(['A49', new Date(Date.UTC(1900, 0, 4)), 5, 'Applied']);
    sheet.addRow(['A49', 3, { formula: 'IF(D3="Applied",5,"")' }, 'Upcoming']);
    const bytes = (await book.xlsx.writeBuffer()) as ArrayBuffer;

    const [tab] = await readExcelSheets(bytes);
    expect(tab.headers).toEqual(['block', 'planned_qty_std', 'applied_qty', 'item_status']);
    expect(tab.rows).toEqual([
      ['A49', '1900-01-04', '5', 'Applied'],
      ['A49', '3', '', 'Upcoming'],
    ]);
    expect([...(tab.dateNumbers ?? [])]).toEqual([['0:1', '5']]);
  });
});

describe("a formula Google wrote for a function Excel hasn't", () => {
  const google = (cached: string) => `IFERROR(__xludf.DUMMYFUNCTION("""IF(K2="","",K2-J2)"""),${cached})`;

  it('reads what it worked out from the formula, where exceljs lost it', () => {
    // The Fertilizer tab's planned_date: text in a cell that shows dates, which exceljs turns into an Invalid Date.
    expect(plainText({ formula: google('"2026-08-01"'), result: new Date(NaN) } as ExcelJS.CellValue).text).toBe('2026-08-01');
    expect(plainText({ formula: google('"2026-08-01"'), result: null } as unknown as ExcelJS.CellValue).text).toBe('2026-08-01');
    // days_late on time: a result of 0, which exceljs drops.
    expect(plainText({ formula: google('0.0') } as ExcelJS.CellValue).text).toBe('0');
    expect(plainText({ formula: google('""') } as ExcelJS.CellValue).text).toBe('');
  });

  it('keeps a result exceljs has, and reads nothing into any other formula', () => {
    expect(plainText({ formula: google('"2026-08-01"'), result: '2026-08-02' } as ExcelJS.CellValue).text).toBe('2026-08-02');
    expect(plainText({ formula: 'IF(M2="Applied",F2,"")' } as ExcelJS.CellValue).text).toBe('');
  });

  it('reads the value Google kept, whatever it is', () => {
    expect(googleCachedValue(google('"Say ""hi"""'))).toBe('Say "hi"');
    expect(googleCachedValue(google('3.5'))).toBe(3.5);
    expect(googleCachedValue(google('TRUE'))).toBe(true);
    // The formula inside has commas and brackets of its own.
    expect(googleCachedValue('IFERROR(__xludf.DUMMYFUNCTION("""QUERY(A:B,""select A, B"")"""),"Urea")')).toBe('Urea');
    expect(googleCachedValue('SUM(A1:A3)')).toBeUndefined();
  });
});
