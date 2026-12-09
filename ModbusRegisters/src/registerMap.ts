/*
 * registerMap.ts
 *
 * Everything in the plugin that does not need DWC or Vue: the four tables, register addressing, value formats,
 * the register names file, CSV import/export and the G-codes that write registers. Kept free of imports so that
 * it can be unit tested with plain Node (see test/registerMap.test.ts).
 */

export type TableId = "holdingRegisters" | "inputRegisters" | "coils" | "discreteInputs";

export interface TableInfo {
	id: TableId;
	label: string;
	/** Leading digit of the 5-digit address, also the M260.5 T parameter */
	digit: 0 | 1 | 3 | 4;
	/** Number of entries in the firmware */
	size: number;
	/** True for coils and discrete inputs */
	isBit: boolean;
	/** True if a Modbus client may write the table */
	clientWritable: boolean;
}

export const Tables: ReadonlyArray<TableInfo> = [
	{ id: "holdingRegisters", label: "Holding registers (4x)", digit: 4, size: 1024, isBit: false, clientWritable: true },
	{ id: "inputRegisters", label: "Input registers (3x)", digit: 3, size: 256, isBit: false, clientWritable: false },
	{ id: "coils", label: "Coils (0x)", digit: 0, size: 256, isBit: true, clientWritable: true },
	{ id: "discreteInputs", label: "Discrete inputs (1x)", digit: 1, size: 256, isBit: true, clientWritable: false },
];

export function getTable(id: TableId): TableInfo {
	const table = Tables.find(t => t.id === id);
	if (table === undefined) {
		throw new Error(`unknown table ${id}`);
	}
	return table;
}

/** 5-digit address as used in register maps, e.g. holding register index 3 -> "40004", coil index 0 -> "00001" */
export function addressLabel(table: TableInfo, index: number): string {
	return `${table.digit}${String(index + 1).padStart(4, "0")}`;
}

/** Inverse of addressLabel: "40004" -> holding register index 3. Returns null if the text is not a valid address. */
export function parseAddress(text: string): { table: TableInfo, index: number } | null {
	const trimmed = text.trim();
	if (!/^\d{5}$/.test(trimmed)) {
		return null;
	}
	const digit = Number(trimmed[0]);
	const table = Tables.find(t => t.digit === digit);
	const index = Number(trimmed.slice(1)) - 1;
	if (table === undefined || index < 0 || index >= table.size) {
		return null;
	}
	return { table, index };
}

// ---- Value formats ----

export type RegisterFormat = "int" | "bits" | "ascii";

export const RegisterFormats: ReadonlyArray<{ value: RegisterFormat, title: string }> = [
	{ value: "int", title: "Signed INT" },
	{ value: "bits", title: "Bits" },
	{ value: "ascii", title: "ASCII" },
];

export const MaxAsciiLength = 64;			// registers; the firmware's M260.5 S limit

/** Interpret a 16-bit register value as a PLC INT */
export function toSigned(value: number): number {
	const v = value & 0xFFFF;
	return (v >= 0x8000) ? v - 0x10000 : v;
}

export function toHex(value: number): string {
	return "0x" + (value & 0xFFFF).toString(16).toUpperCase().padStart(4, "0");
}

/** Bits 0-15 of a register, bit 0 first */
export function toBits(value: number): Array<boolean> {
	const bits: Array<boolean> = [];
	for (let i = 0; i < 16; i++) {
		bits.push(((value >> i) & 1) !== 0);
	}
	return bits;
}

/** Unpack text from registers, stopping at the first zero byte. swapped = first character in the low byte, as in the firmware's default (M586.5 E1). */
export function unpackAscii(registers: ReadonlyArray<number>, swapped: boolean): string {
	let text = "";
	for (const reg of registers) {
		const hi = (reg >> 8) & 0xFF, lo = reg & 0xFF;
		for (const c of (swapped ? [lo, hi] : [hi, lo])) {
			if (c === 0) {
				return text;
			}
			text += (c >= 0x20 && c < 0x7F) ? String.fromCharCode(c) : "�";
		}
	}
	return text;
}

// ---- Register names file ----

export interface RegisterEntry {
	/** Readable name chosen by the user */
	name?: string;
	/** How to show a register; registers only. Default "int". */
	format?: RegisterFormat;
	/** Number of registers holding the text, for format "ascii" */
	length?: number;
	/** Optional names of bits 0-15, for format "bits" */
	bitNames?: Array<string>;
}

export interface RegisterMap {
	version: 1;
	/** Byte order of text: true = first character in the low byte (the firmware default) */
	asciiByteSwapped: boolean;
	/** Keyed by 5-digit address, e.g. "40004" */
	entries: Record<string, RegisterEntry>;
}

export const RegisterMapFile = "0:/sys/modbus-registers.json";

export function emptyMap(): RegisterMap {
	return { version: 1, asciiByteSwapped: true, entries: {} };
}

/** Remove what carries no information, so that the file stays small and readable */
function cleanEntry(entry: RegisterEntry, table: TableInfo): RegisterEntry | null {
	const clean: RegisterEntry = {};
	const name = (typeof entry.name === "string") ? entry.name.trim() : "";
	if (name !== "") {
		clean.name = name;
	}
	if (!table.isBit && entry.format !== undefined && entry.format !== "int" && RegisterFormats.some(f => f.value === entry.format)) {
		clean.format = entry.format;
		if (entry.format === "ascii") {
			clean.length = clampInt(entry.length ?? 1, 1, MaxAsciiLength);
		}
		if (entry.format === "bits" && Array.isArray(entry.bitNames)) {
			const bitNames = entry.bitNames.slice(0, 16).map(n => (typeof n === "string") ? n.trim() : "");
			while (bitNames.length > 0 && bitNames[bitNames.length - 1] === "") {
				bitNames.pop();
			}
			if (bitNames.length > 0) {
				clean.bitNames = bitNames;
			}
		}
	}
	return (Object.keys(clean).length === 0) ? null : clean;
}

function clampInt(value: unknown, min: number, max: number): number {
	const n = Math.round(Number(value));
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min;
}

/** Parse the names file. Unknown or invalid entries are dropped rather than failing the whole file. */
export function parseMap(text: string): RegisterMap {
	const map = emptyMap();
	if (text.trim() === "") {
		return map;
	}
	const raw = JSON.parse(text);
	if (raw === null || typeof raw !== "object") {
		throw new Error("register names file is not a JSON object");
	}
	if (typeof raw.asciiByteSwapped === "boolean") {
		map.asciiByteSwapped = raw.asciiByteSwapped;
	}
	if (raw.entries !== null && typeof raw.entries === "object") {
		for (const [key, value] of Object.entries(raw.entries)) {
			const address = parseAddress(key);
			if (address !== null && value !== null && typeof value === "object") {
				const entry = cleanEntry(value as RegisterEntry, address.table);
				if (entry !== null) {
					map.entries[addressLabel(address.table, address.index)] = entry;
				}
			}
		}
	}
	return map;
}

/** Serialise the names file, entries sorted by address */
export function serializeMap(map: RegisterMap): string {
	const entries: Record<string, RegisterEntry> = {};
	for (const key of Object.keys(map.entries).sort()) {
		const address = parseAddress(key);
		if (address !== null) {
			const entry = cleanEntry(map.entries[key], address.table);
			if (entry !== null) {
				entries[key] = entry;
			}
		}
	}
	return JSON.stringify({ version: 1, asciiByteSwapped: map.asciiByteSwapped, entries }, null, "\t") + "\n";
}

/** Set or clear (when the result is empty) one entry */
export function updateEntry(map: RegisterMap, table: TableInfo, index: number, change: Partial<RegisterEntry>): void {
	const key = addressLabel(table, index);
	const entry = cleanEntry({ ...(map.entries[key] ?? {}), ...change }, table);
	if (entry === null) {
		delete map.entries[key];
	} else {
		map.entries[key] = entry;
	}
}

/**
 * For each register covered by an ASCII field other than its first, the index of the field's first register.
 * Fields that overlap a later field are cut short at it.
 */
export function asciiContinuations(map: RegisterMap, table: TableInfo): Map<number, number> {
	const result = new Map<number, number>();
	if (table.isBit) {
		return result;
	}
	for (let index = 0; index < table.size; index++) {
		const entry = map.entries[addressLabel(table, index)];
		if (entry?.format === "ascii" && !result.has(index)) {
			const length = entry.length ?? 1;
			for (let i = 1; i < length && index + i < table.size; i++) {
				if (map.entries[addressLabel(table, index + i)]?.format === "ascii") {
					break;			// another field starts here
				}
				result.set(index + i, index);
			}
		}
	}
	return result;
}

/** Usable length of the ASCII field starting at index, taking account of a following field and the end of the table */
export function asciiFieldLength(map: RegisterMap, table: TableInfo, index: number): number {
	const length = map.entries[addressLabel(table, index)]?.length ?? 1;
	let n = 1;
	while (n < length && index + n < table.size && map.entries[addressLabel(table, index + n)]?.format !== "ascii") {
		n++;
	}
	return n;
}

// ---- CSV import and export ----

const CsvHeader = ["address", "name", "format", "length", "bitNames"];

function csvField(value: string): string {
	return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Export the names as CSV: address,name,format,length,bitNames (bit names separated by '|') */
export function mapToCsv(map: RegisterMap): string {
	const lines = [CsvHeader.join(",")];
	for (const key of Object.keys(map.entries).sort()) {
		const e = map.entries[key];
		lines.push([key, e.name ?? "", e.format ?? "", (e.format === "ascii") ? String(e.length ?? 1) : "", (e.bitNames ?? []).join("|")].map(csvField).join(","));
	}
	return lines.join("\r\n") + "\r\n";
}

/** Split CSV text into rows of fields, handling quoted fields with commas, quotes and line breaks */
export function parseCsvRows(text: string): Array<Array<string>> {
	const rows: Array<Array<string>> = [];
	let row: Array<string> = [], field = "", inQuotes = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (inQuotes) {
			if (c === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i++;
				} else {
					inQuotes = false;
				}
			} else {
				field += c;
			}
		} else if (c === '"') {
			inQuotes = true;
		} else if (c === "," || c === ";") {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && text[i + 1] === "\n") {
				i++;
			}
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else {
			field += c;
		}
	}
	if (field !== "" || row.length > 0) {
		row.push(field);
		rows.push(row);
	}
	return rows.filter(r => r.some(f => f.trim() !== ""));
}

export interface CsvImportResult {
	imported: number;
	errors: Array<string>;
}

/**
 * Merge CSV rows into the map. The first column is the 5-digit address and the second the name; format, length and bit names are optional.
 * A header row is recognised and skipped. Rows that cannot be used are reported and skipped.
 */
export function importCsv(map: RegisterMap, text: string): CsvImportResult {
	const result: CsvImportResult = { imported: 0, errors: [] };
	const rows = parseCsvRows(text.replace(/^﻿/, ""));
	rows.forEach((row, rowIndex) => {
		const lineNumber = rowIndex + 1;
		if (rowIndex === 0 && row[0]?.trim().toLowerCase() === "address") {
			return;
		}
		const address = parseAddress(row[0] ?? "");
		if (address === null) {
			result.errors.push(`row ${lineNumber}: "${row[0] ?? ""}" is not a 5-digit register address`);
			return;
		}
		const formatText = (row[2] ?? "").trim().toLowerCase();
		const change: RegisterEntry = { name: row[1] ?? "" };
		if (formatText !== "") {
			if (!RegisterFormats.some(f => f.value === formatText)) {
				result.errors.push(`row ${lineNumber}: unknown format "${row[2]}" (use int, bits or ascii)`);
				return;
			}
			change.format = formatText as RegisterFormat;
			if (change.format === "ascii") {
				change.length = clampInt(row[3] || 1, 1, MaxAsciiLength);
			}
			if (change.format === "bits" && (row[4] ?? "").trim() !== "") {
				change.bitNames = row[4].split("|");
			}
		}
		// Replace the whole entry, so that a row without a format resets the register to INT
		const key = addressLabel(address.table, address.index);
		delete map.entries[key];
		updateEntry(map, address.table, address.index, change);
		result.imported++;
	});
	return result;
}

// ---- G-codes that write registers (see M260.5 in the firmware's MODBUS_TCP.md) ----

/** Quote text for a G-code string parameter: RRF doubles " and ' inside quoted strings */
export function quoteGCodeString(text: string): string {
	return '"' + text.replace(/"/g, '""').replace(/'/g, "''") + '"';
}

/** M260.5 R parameter: the 5-digit address for 1x/3x/4x; coils need T0 and the 0-based index */
function addressParams(table: TableInfo, index: number): string {
	return (table.digit === 0) ? `T0 R${index}` : `R${addressLabel(table, index)}`;
}

/** Write a register value (-32768..65535) or a bit table entry (0 or 1) */
export function writeValueCode(table: TableInfo, index: number, value: number): string {
	if (table.isBit) {
		return `M260.5 ${addressParams(table, index)} B${value ? 1 : 0}`;
	}
	const v = Math.round(value);
	if (!Number.isFinite(v) || v < -32768 || v > 65535) {
		throw new Error("value must be between -32768 and 65535");
	}
	return `M260.5 ${addressParams(table, index)} B${v}`;
}

/** Set or clear one bit of a register without changing the others */
export function writeBitCode(table: TableInfo, index: number, bit: number, on: boolean): string {
	if (table.isBit || bit < 0 || bit > 15) {
		throw new Error("bit writes need a register and a bit number 0-15");
	}
	return `M260.5 ${addressParams(table, index)} D${bit} B${on ? 1 : 0}`;
}

/** Write text into an ASCII field of `length` registers, zero-filling the rest */
export function writeAsciiCode(table: TableInfo, index: number, text: string, length: number, swapped: boolean): string {
	if (table.isBit) {
		throw new Error("text can only be written to registers");
	}
	if (text.length > 2 * length) {
		throw new Error(`text is longer than ${2 * length} characters`);
	}
	if (/[^\x20-\x7E]/.test(text)) {
		throw new Error("only printable ASCII characters can be written");
	}
	return `M260.5 ${addressParams(table, index)} S${quoteGCodeString(text)} L${length} E${swapped ? 1 : 0}`;
}
