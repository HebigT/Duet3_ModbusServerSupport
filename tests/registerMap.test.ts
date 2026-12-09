// Unit tests for src/registerMap.ts. Run with: node --experimental-strip-types --test tests/*.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	addressLabel, asciiContinuations, asciiFieldLength, emptyMap, getTable, importCsv, mapToCsv, parseAddress,
	parseCsvRows, parseMap, quoteGCodeString, serializeMap, toBits, toHex, toSigned, unpackAscii, updateEntry,
	writeAsciiCode, writeBitCode, writeValueCode
} from "../ModbusRegisters/src/registerMap.ts";

const holding = getTable("holdingRegisters");
const input = getTable("inputRegisters");
const coils = getTable("coils");
const discrete = getTable("discreteInputs");

test("addresses", () => {
	assert.equal(addressLabel(holding, 0), "40001");
	assert.equal(addressLabel(holding, 3), "40004");
	assert.equal(addressLabel(holding, 1023), "41024");
	assert.equal(addressLabel(coils, 0), "00001");
	assert.equal(addressLabel(discrete, 255), "10256");
	assert.deepEqual(parseAddress("40004"), { table: holding, index: 3 });
	assert.deepEqual(parseAddress(" 30001 "), { table: input, index: 0 });
	assert.deepEqual(parseAddress("00256"), { table: coils, index: 255 });
	assert.equal(parseAddress("41025"), null);			// beyond the table
	assert.equal(parseAddress("30257"), null);
	assert.equal(parseAddress("40000"), null);
	assert.equal(parseAddress("20001"), null);			// no 2x table
	assert.equal(parseAddress("4001"), null);
	assert.equal(parseAddress("abc"), null);
});

test("value formats", () => {
	assert.equal(toSigned(0), 0);
	assert.equal(toSigned(32767), 32767);
	assert.equal(toSigned(32768), -32768);
	assert.equal(toSigned(65535), -1);
	assert.equal(toHex(255), "0x00FF");
	const bits = toBits(0b1000_0000_0000_1001);
	assert.equal(bits.length, 16);
	assert.deepEqual([bits[0], bits[1], bits[3], bits[15]], [true, false, true, true]);
	// "SN-1" byte-swapped: 'S' in the low byte
	assert.equal(unpackAscii([0x4E53, 0x312D], true), "SN-1");
	assert.equal(unpackAscii([0x534E, 0x2D31], false), "SN-1");
	assert.equal(unpackAscii([0x4241, 0x0043, 0x4545], true), "ABC");		// stops at a zero byte
	assert.equal(unpackAscii([0x0141], true), "A�");					// non-printable shown as a replacement character
});

test("map file round trip and cleaning", () => {
	const map = emptyMap();
	updateEntry(map, holding, 3, { name: " PLC tick " });
	updateEntry(map, holding, 49, { name: "Results", format: "bits", bitNames: ["Pass", "Fail", "", ""] });
	updateEntry(map, holding, 119, { name: "Serial number", format: "ascii", length: 8 });
	updateEntry(map, coils, 0, { name: "Start", format: "ascii", length: 4 });		// formats don't apply to bit tables
	updateEntry(map, holding, 10, { name: "" });									// nothing to keep
	assert.deepEqual(Object.keys(map.entries).sort(), ["00001", "40004", "40050", "40120"]);
	assert.deepEqual(map.entries["40004"], { name: "PLC tick" });
	assert.deepEqual(map.entries["40050"], { name: "Results", format: "bits", bitNames: ["Pass", "Fail"] });
	assert.deepEqual(map.entries["00001"], { name: "Start" });

	const text = serializeMap(map);
	const back = parseMap(text);
	assert.deepEqual(back, map);

	// Clearing the name of an INT register removes the entry
	updateEntry(map, holding, 3, { name: "" });
	assert.equal(map.entries["40004"], undefined);

	// Bad entries in a hand-edited file are dropped, good ones kept
	const parsed = parseMap(JSON.stringify({ asciiByteSwapped: false, entries: { "99999": { name: "x" }, "40002": { name: "ok", format: "nonsense" }, "40003": "junk", "40005": { format: "ascii", length: 500 } } }));
	assert.equal(parsed.asciiByteSwapped, false);
	assert.deepEqual(parsed.entries, { "40002": { name: "ok" }, "40005": { format: "ascii", length: 64 } });
	assert.deepEqual(parseMap(""), emptyMap());
	assert.throws(() => parseMap("[1,"));
});

test("ascii fields", () => {
	const map = emptyMap();
	updateEntry(map, holding, 10, { format: "ascii", length: 4 });		// 40011-40014
	updateEntry(map, holding, 12, { format: "ascii", length: 2 });		// starts inside the first one, which is cut short
	updateEntry(map, holding, 1022, { format: "ascii", length: 8 });		// runs off the end of the table
	const cont = asciiContinuations(map, holding);
	assert.equal(cont.get(11), 10);
	assert.equal(cont.has(12), false);
	assert.equal(cont.get(13), 12);
	assert.equal(cont.has(14), false);
	assert.equal(cont.get(1023), 1022);
	assert.equal(asciiFieldLength(map, holding, 10), 2);
	assert.equal(asciiFieldLength(map, holding, 12), 2);
	assert.equal(asciiFieldLength(map, holding, 1022), 2);
	assert.equal(asciiContinuations(map, coils).size, 0);
});

test("csv", () => {
	assert.deepEqual(parseCsvRows('a,"b,c","d ""e"""\r\n\r\n1;2\n"multi\nline",x'), [["a", "b,c", 'd "e"'], ["1", "2"], ["multi\nline", "x"]]);

	const map = emptyMap();
	const result = importCsv(map, "﻿address,name,format,length,bitNames\n40004,PLC tick\n40050,Results,bits,,Pass|Fail\n40120,\"Serial, number\",ASCII,8\n41025,Too far\n40001,Bad,float\n");
	assert.equal(result.imported, 3);
	assert.equal(result.errors.length, 2);
	assert.match(result.errors[0], /row 5/);
	assert.match(result.errors[1], /unknown format/);
	assert.deepEqual(map.entries["40050"], { name: "Results", format: "bits", bitNames: ["Pass", "Fail"] });
	assert.deepEqual(map.entries["40120"], { name: "Serial, number", format: "ascii", length: 8 });

	// Export and re-import gives the same map
	const again = emptyMap();
	assert.equal(importCsv(again, mapToCsv(map)).errors.length, 0);
	assert.deepEqual(again, map);

	// A row without a format resets the register to INT
	importCsv(map, "40050,Results\n");
	assert.deepEqual(map.entries["40050"], { name: "Results" });
});

test("g-codes", () => {
	assert.equal(writeValueCode(holding, 3, 1234), "M260.5 R40004 B1234");
	assert.equal(writeValueCode(holding, 3, -1), "M260.5 R40004 B-1");
	assert.equal(writeValueCode(input, 0, 7), "M260.5 R30001 B7");
	assert.equal(writeValueCode(coils, 12, 1), "M260.5 T0 R12 B1");
	assert.equal(writeValueCode(discrete, 0, 0), "M260.5 R10001 B0");
	assert.throws(() => writeValueCode(holding, 0, 65536));
	assert.throws(() => writeValueCode(holding, 0, NaN));
	assert.equal(writeBitCode(holding, 49, 3, true), "M260.5 R40050 D3 B1");
	assert.throws(() => writeBitCode(coils, 0, 0, true));
	assert.throws(() => writeBitCode(holding, 0, 16, true));
	assert.equal(quoteGCodeString(`a"b'c`), `"a""b''c"`);
	assert.equal(writeAsciiCode(holding, 119, "SN-1", 8, true), 'M260.5 R40120 S"SN-1" L8 E1');
	assert.throws(() => writeAsciiCode(holding, 0, "toolong", 3, true));
	assert.throws(() => writeAsciiCode(holding, 0, "é", 3, true));
});
