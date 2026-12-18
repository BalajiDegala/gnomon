/** The columns users.csv must have (same as the server). */
export const USERS_CSV_COLUMNS = [
  'Emp ID',
  'User ID',
  'Mail ID',
  'Emp name',
  'New Designation',
  'Dept',
  'Leave Approver 1',
  'Leave Approver 2',
  'Email Triggers',
] as const;

/** Splits CSV text into rows of cells (quotes, "" escapes, CRLF and a BOM handled). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"') {
      quoted = true;
    } else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && source[index + 1] === '\n') index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += character;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((value) => value.trim() !== ''));
}

export interface UsersCsvPreviewRow {
  rowNumber: number;
  employeeId: string;
  userId: string;
  email: string;
  fullName: string;
  designation: string;
  departmentName: string;
  leaveApprover1: string;
  leaveApprover2: string;
  /** Quick checks before validating on the server. */
  problems: string[];
}

export interface UsersCsvPreview {
  headers: string[];
  missingColumns: string[];
  rows: UsersCsvPreviewRow[];
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What the chosen file contains, read in the browser before anything is sent. */
export function previewUsersCsv(text: string): UsersCsvPreview {
  const [headerCells = [], ...records] = parseCsv(text);
  const headers = headerCells.map((value) => value.trim());
  const missingColumns = USERS_CSV_COLUMNS.filter((column) => !headers.includes(column));
  const at = (cells: string[], column: string) => (cells[headers.indexOf(column)] ?? '').trim();
  const seen = new Set<string>();
  const rows = records.map((cells, index) => {
    const employeeId = at(cells, 'Emp ID').toUpperCase();
    const email = at(cells, 'Mail ID').toLowerCase();
    const problems: string[] = [];
    if (cells.length !== headers.length) problems.push('Wrong number of columns');
    if (!/^[A-Z0-9_-]{2,50}$/.test(employeeId)) problems.push('Emp ID is invalid');
    if (!/^[a-z0-9._-]{2,80}$/.test(at(cells, 'User ID').toLowerCase())) {
      problems.push('User ID is invalid');
    }
    if (!EMAIL.test(email)) problems.push('Mail ID is invalid');
    if (!at(cells, 'Emp name')) problems.push('Emp name is required');
    if (!at(cells, 'New Designation')) problems.push('New Designation is required');
    if (!at(cells, 'Dept')) problems.push('Dept is required');
    if (employeeId && seen.has(employeeId)) problems.push('Emp ID is duplicated');
    seen.add(employeeId);
    const approver = (column: string) => {
      const value = at(cells, column);
      return value.toUpperCase() === 'NA' ? '' : value;
    };
    return {
      rowNumber: index + 2,
      employeeId,
      userId: at(cells, 'User ID').toLowerCase(),
      email,
      fullName: at(cells, 'Emp name').replace(/\s+/g, ' '),
      designation: at(cells, 'New Designation'),
      departmentName: at(cells, 'Dept'),
      leaveApprover1: approver('Leave Approver 1'),
      leaveApprover2: approver('Leave Approver 2'),
      problems,
    };
  });
  return { headers, missingColumns, rows };
}
