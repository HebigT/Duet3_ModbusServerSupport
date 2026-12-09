<style scoped>
.bit-box {
	min-width: 22px !important;
	width: 22px;
	height: 22px !important;
	padding: 0 !important;
	font-size: 10px;
}

.name-field {
	min-width: 12rem;
}

.mono {
	font-family: monospace;
}
</style>

<template>
	<div class="pa-3">
		<v-card>
			<v-card-title class="d-flex flex-wrap align-center ga-2">
				<v-icon icon="mdi-lan-connect" />
				<span>Modbus TCP server</span>
				<v-spacer />
				<template v-if="status !== null">
					<v-chip size="small" :color="status.clients > 0 ? 'success' : undefined" variant="tonal">
						{{ status.clients }} client{{ status.clients === 1 ? "" : "s" }}
					</v-chip>
					<v-chip size="small" variant="tonal">{{ status.requests }} requests</v-chip>
					<v-chip size="small" variant="tonal" :color="status.exceptions > 0 ? 'warning' : undefined">
						{{ status.exceptions }} exceptions
					</v-chip>
					<v-chip size="small" variant="tonal" :color="idleColor">
						{{ status.idleTime < 0 ? "no requests yet" : `last request ${status.idleTime.toFixed(1)} s ago` }}
					</v-chip>
				</template>
			</v-card-title>

			<v-alert v-if="!isConnected" type="info" variant="tonal" density="compact" class="mx-4 mb-2"
					 text="Connect to the Duet to see the Modbus registers." />
			<v-alert v-else-if="notSupported" type="warning" variant="tonal" density="compact" class="mx-4 mb-2"
					 text="This firmware has no Modbus TCP server (object model key 'modbus' not found)." />
			<v-alert v-else-if="pollError !== null" type="error" variant="tonal" density="compact" class="mx-4 mb-2"
					 :text="`Reading the registers failed: ${pollError}`" />
			<v-alert v-if="mapLoadError !== null" type="warning" variant="tonal" density="compact" class="mx-4 mb-2">
				Could not read {{ RegisterMapFile }}: {{ mapLoadError }}. Register names are not saved until it can be read.
				<template #append>
					<v-btn size="small" variant="text" @click="loadMap">Retry</v-btn>
				</template>
			</v-alert>

			<v-tabs v-model="tableId" density="compact" show-arrows>
				<v-tab v-for="t in Tables" :key="t.id" :value="t.id">{{ t.label }}</v-tab>
			</v-tabs>

			<v-card-text>
				<div class="d-flex flex-wrap align-center ga-3 mb-2">
					<v-text-field v-model="search" prepend-inner-icon="mdi-magnify" placeholder="Search address or name"
								  density="compact" variant="outlined" hide-details clearable style="max-width: 20rem" />
					<v-switch v-model="namedOnly" label="Named only" density="compact" hide-details color="primary" />
					<v-switch v-if="!table.isBit" :model-value="map.asciiByteSwapped" label="ASCII byte-swapped"
							  density="compact" hide-details color="primary"
							  title="On: the first character of each pair is in the low byte (as the PLC software expects)"
							  @update:model-value="setByteSwapped" />
					<v-spacer />
					<v-chip size="small" variant="text" :prepend-icon="saveIcon">{{ saveText }}</v-chip>
					<v-btn size="small" variant="tonal" prepend-icon="mdi-file-import" :disabled="!canSave" @click="fileInput?.click()">
						Import CSV
					</v-btn>
					<v-btn size="small" variant="tonal" prepend-icon="mdi-file-export" @click="exportCsv">Export CSV</v-btn>
				</div>

				<!-- Virtual scrolling: only the rows in view are created, so all 1024 registers scroll smoothly -->
				<v-data-table-virtual :headers="headers" :items="rows" item-value="index" density="compact" hover fixed-header
									  height="calc(100vh - 320px)" no-data-text="No registers match">
					<template #item.address="{ item }">
						<span class="mono">{{ item.address }}</span>
					</template>

					<template #item.index="{ item }">
						<span class="mono text-medium-emphasis">[{{ item.index }}]</span>
					</template>

					<template #item.name="{ item }">
						<v-text-field :model-value="entryOf(item.index)?.name ?? ''" class="name-field" density="compact"
									  variant="underlined" hide-details single-line placeholder="—" :disabled="!canSave"
									  @update:model-value="(v: string) => setName(item.index, v)" />
					</template>

					<template #item.format="{ item }">
						<template v-if="!table.isBit">
							<span v-if="continuations.has(item.index)" class="text-medium-emphasis">
								↳ {{ addressLabel(table, continuations.get(item.index)!) }}
							</span>
							<div v-else class="d-flex align-center ga-1">
								<v-select :model-value="formatOf(item.index)" :items="RegisterFormats" item-title="title" item-value="value"
										  density="compact" variant="underlined" hide-details style="width: 8rem" :disabled="!canSave"
										  @update:model-value="(f: RegisterFormat) => setFormat(item.index, f)" />
								<v-text-field v-if="formatOf(item.index) === 'ascii'" :model-value="entryOf(item.index)?.length ?? 1"
											  type="number" :min="1" :max="MaxAsciiLength" density="compact" variant="underlined"
											  hide-details style="width: 4rem" title="Number of registers holding the text"
											  :disabled="!canSave" @update:model-value="(v: string) => setAsciiLength(item.index, v)" />
							</div>
						</template>
					</template>

					<template #item.value="{ item }">
						<template v-if="valueOf(item.index) === null">
							<span class="text-medium-emphasis">—</span>
						</template>

						<!-- Coils and discrete inputs -->
						<v-checkbox-btn v-else-if="table.isBit" :model-value="valueOf(item.index) !== 0" :disabled="!isConnected"
										density="compact" @update:model-value="(on: boolean | null) => write(writeValueCode(table, item.index, on ? 1 : 0))" />

						<!-- Continuation of an ASCII field -->
						<span v-else-if="continuations.has(item.index)" class="text-medium-emphasis mono">
							{{ valueOf(item.index) }}
						</span>

						<!-- Bits of a register -->
						<div v-else-if="formatOf(item.index) === 'bits'" class="d-flex flex-wrap ga-1">
							<v-btn v-for="bit in 16" :key="bit" class="bit-box" size="x-small" :disabled="!isConnected"
								   :color="bitsOf(item.index)[bit - 1] ? 'primary' : undefined"
								   :variant="bitsOf(item.index)[bit - 1] ? 'flat' : 'outlined'"
								   :title="bitTitle(item.index, bit - 1)"
								   @click="write(writeBitCode(table, item.index, bit - 1, !bitsOf(item.index)[bit - 1]))">
								{{ bit - 1 }}
							</v-btn>
						</div>

						<!-- ASCII field -->
						<v-btn v-else-if="formatOf(item.index) === 'ascii'" variant="text" size="small" class="mono text-none"
							   :disabled="!isConnected" @click="openValueDialog(item.index)">
							"{{ asciiOf(item.index) }}"
						</v-btn>

						<!-- Signed INT -->
						<v-btn v-else variant="text" size="small" class="mono" :disabled="!isConnected" @click="openValueDialog(item.index)">
							{{ toSigned(valueOf(item.index)!) }}
						</v-btn>
					</template>

					<template #item.raw="{ item }">
						<span v-if="!table.isBit && valueOf(item.index) !== null" class="mono text-medium-emphasis">
							{{ toHex(valueOf(item.index)!) }}
						</span>
					</template>

					<template #item.actions="{ item }">
						<v-btn v-if="!table.isBit && formatOf(item.index) === 'bits' && !continuations.has(item.index)"
							   icon="mdi-pencil" size="x-small" variant="text" title="Name the bits" :disabled="!canSave"
							   @click="openBitNamesDialog(item.index)" />
					</template>
				</v-data-table-virtual>
				<div class="text-caption text-medium-emphasis mt-1">{{ rows.length }} of {{ table.size }} shown</div>
			</v-card-text>
		</v-card>

		<!-- Write a value -->
		<v-dialog v-model="valueDialog.show" max-width="420">
			<v-card :title="`Write ${addressLabel(table, valueDialog.index)}${entryOf(valueDialog.index)?.name ? ' – ' + entryOf(valueDialog.index)!.name : ''}`">
				<v-card-text>
					<v-text-field v-if="valueDialog.kind === 'int'" v-model="valueDialog.text" label="Value (-32768 to 65535)"
								  type="number" autofocus @keyup.enter="applyValueDialog" />
					<v-text-field v-else v-model="valueDialog.text" :label="`Text (up to ${2 * valueDialog.length} characters)`"
								  :counter="2 * valueDialog.length" :maxlength="2 * valueDialog.length" autofocus
								  @keyup.enter="applyValueDialog" />
				</v-card-text>
				<v-card-actions>
					<v-spacer />
					<v-btn variant="text" @click="valueDialog.show = false">Cancel</v-btn>
					<v-btn color="primary" variant="flat" @click="applyValueDialog">Write</v-btn>
				</v-card-actions>
			</v-card>
		</v-dialog>

		<!-- Name the bits of a register -->
		<v-dialog v-model="bitNamesDialog.show" max-width="560">
			<v-card :title="`Bit names for ${addressLabel(table, bitNamesDialog.index)}`">
				<v-card-text>
					<v-row dense>
						<v-col v-for="bit in 16" :key="bit" cols="6">
							<v-text-field v-model="bitNamesDialog.names[bit - 1]" :label="`Bit ${bit - 1}`" density="compact" hide-details />
						</v-col>
					</v-row>
				</v-card-text>
				<v-card-actions>
					<v-spacer />
					<v-btn variant="text" @click="bitNamesDialog.show = false">Cancel</v-btn>
					<v-btn color="primary" variant="flat" @click="applyBitNamesDialog">OK</v-btn>
				</v-card-actions>
			</v-card>
		</v-dialog>

		<v-snackbar v-model="snackbar.show" :color="snackbar.color" :timeout="snackbar.timeout">
			<div style="white-space: pre-line">{{ snackbar.text }}</div>
		</v-snackbar>

		<input ref="fileInput" type="file" accept=".csv,text/csv,text/plain" hidden @change="onImportFile" />
	</div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useMachineStore } from "DuetWebControl";
import { FileNotFoundError } from "@duet3d/connectors";

import {
	addressLabel, asciiContinuations, asciiFieldLength, emptyMap, getTable, importCsv, mapToCsv, MaxAsciiLength,
	parseMap, RegisterFormats, RegisterMapFile, serializeMap, Tables, toBits, toHex, toSigned, unpackAscii, updateEntry,
	writeAsciiCode, writeBitCode, writeValueCode,
	type RegisterEntry, type RegisterFormat, type RegisterMap, type TableId
} from "./registerMap";

const PollInterval = 500;				// ms between register reads
const SaveDelay = 1500;					// ms after the last change before the names file is written

const machineStore = useMachineStore();
const isConnected = computed(() => machineStore.isConnected);

// ---- Table selection, filtering and rows ----

const tableId = ref<TableId>("holdingRegisters");
const table = computed(() => getTable(tableId.value));
const search = ref<string | null>("");
const namedOnly = ref(false);

const headers = computed(() => {
	const h: Array<{ title: string, key: string, sortable: boolean, width?: string }> = [
		{ title: "Address", key: "address", sortable: false, width: "6rem" },
		{ title: "Index", key: "index", sortable: false, width: "5rem" },
		{ title: "Name", key: "name", sortable: false },
	];
	if (!table.value.isBit) {
		h.push({ title: "Format", key: "format", sortable: false, width: "13rem" });
	}
	h.push({ title: "Value", key: "value", sortable: false });
	if (!table.value.isBit) {
		h.push({ title: "Raw", key: "raw", sortable: false, width: "6rem" });
		h.push({ title: "", key: "actions", sortable: false, width: "3rem" });
	}
	return h;
});

interface Row {
	index: number;
	address: string;
}

const rows = computed<Array<Row>>(() => {
	const t = table.value;
	const term = (search.value ?? "").trim().toLowerCase();
	const filtering = namedOnly.value || term !== "";
	const entries = filtering ? map.value.entries : null;		// only read the names when a filter needs them
	const result: Array<Row> = [];
	for (let index = 0; index < t.size; index++) {
		const address = addressLabel(t, index);
		if (entries !== null) {
			const name = entries[address]?.name ?? "";
			if (namedOnly.value && name === "") {
				continue;
			}
			if (term !== "" && !address.includes(term) && String(index) !== term && !name.toLowerCase().includes(term)) {
				continue;
			}
		}
		result.push({ index, address });
	}
	return result;
});

// ---- Register values, read from the object model ----

const values = ref<Array<number>>([]);
const notSupported = ref(false);
const pollError = ref<string | null>(null);

interface ServerStatus {
	clients: number;
	requests: number;
	exceptions: number;
	idleTime: number;
}
const status = ref<ServerStatus | null>(null);

const idleColor = computed(() => {
	if (status.value === null || status.value.idleTime < 0) {
		return undefined;
	}
	return (status.value.idleTime > 5) ? "warning" : "success";
});

/** Read a whole array from the object model, following the 'next' field for long arrays */
async function readArray(key: string): Promise<Array<unknown> | null> {
	let result: Array<unknown> = [];
	let next = 0;
	for (let page = 0; page < 16; page++) {
		const response = await machineStore.request("GET", "rr_model", { key, flags: `a${next}` });
		if (response === null || typeof response !== "object" || !Array.isArray(response.result)) {
			return null;
		}
		result = result.concat(response.result);
		const nextElement = (typeof response.next === "number") ? response.next : 0;
		if (nextElement <= next || nextElement === 0) {
			break;
		}
		next = nextElement;
	}
	return result;
}

let polling = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;

async function poll() {
	if (polling || !isConnected.value || document.hidden) {
		return;
	}
	polling = true;
	const polledTable = tableId.value;
	try {
		// No depth flag: RRF counts the root of the object model as depth 1 even when a key is given, so "d1" returned an empty object.
		// The register tables inside 'modbus' are limited to 16 entries each in this reply, so it stays small.
		const statusResponse = await machineStore.request("GET", "rr_model", { key: "modbus" });
		const s = statusResponse?.result;
		if (s === null || s === undefined || typeof s !== "object") {
			notSupported.value = true;
			status.value = null;
			values.value = [];
			return;
		}
		notSupported.value = false;
		status.value = {
			clients: Number(s.clients ?? 0),
			requests: Number(s.requests ?? 0),
			exceptions: Number(s.exceptions ?? 0),
			idleTime: Number(s.idleTime ?? -1),
		};

		const array = await readArray(`modbus.${polledTable}`);
		if (polledTable !== tableId.value) {
			return;							// the user switched tables while we were reading
		}
		if (array === null) {
			throw new Error(`modbus.${polledTable} was not returned`);
		}
		applyValues(array.map(v => (typeof v === "boolean") ? (v ? 1 : 0) : Number(v)));
		pollError.value = null;
	} catch (e) {
		pollError.value = errorText(e);
	} finally {
		polling = false;
	}
}

/** Copy new values into the existing array, touching only the entries that changed, so that Vue redraws only those rows */
function applyValues(newValues: Array<number>) {
	const current = values.value;
	if (current.length !== newValues.length) {
		values.value = newValues;
		return;
	}
	for (let i = 0; i < newValues.length; i++) {
		if (current[i] !== newValues[i]) {
			current[i] = newValues[i];
		}
	}
}

function refreshSoon() {
	setTimeout(poll, 50);
}

watch(tableId, () => {
	values.value = [];
	refreshSoon();
});

function valueOf(index: number): number | null {
	const v = values.value[index];
	return (v === undefined || Number.isNaN(v)) ? null : v;
}

function bitsOf(index: number): Array<boolean> {
	return toBits(valueOf(index) ?? 0);
}

function asciiOf(index: number): string {
	const length = asciiFieldLength(map.value, table.value, index);
	return unpackAscii(values.value.slice(index, index + length), map.value.asciiByteSwapped);
}

// ---- Register names file ----

const map = ref<RegisterMap>(emptyMap());
const mapLoaded = ref(false);
const mapLoadError = ref<string | null>(null);
type SaveState = "saved" | "pending" | "saving" | "error";
const saveState = ref<SaveState>("saved");
let saveTimer: ReturnType<typeof setTimeout> | null = null;

const canSave = computed(() => isConnected.value && mapLoaded.value && mapLoadError.value === null);
const continuations = computed(() => asciiContinuations(map.value, table.value));

const saveText = computed(() => {
	switch (saveState.value) {
		case "pending": return "Unsaved changes";
		case "saving": return "Saving…";
		case "error": return "Save failed";
		default: return "Names saved";
	}
});
const saveIcon = computed(() => {
	switch (saveState.value) {
		case "pending": return "mdi-content-save-edit";
		case "saving": return "mdi-content-save-move";
		case "error": return "mdi-content-save-alert";
		default: return "mdi-content-save-check";
	}
});

async function loadMap() {
	mapLoaded.value = false;
	mapLoadError.value = null;
	try {
		const text = await machineStore.download({ filename: RegisterMapFile, type: "text" }, false, false, false);
		map.value = parseMap(String(text ?? ""));
		mapLoaded.value = true;
	} catch (e) {
		if (e instanceof FileNotFoundError) {
			map.value = emptyMap();				// nothing named yet
			mapLoaded.value = true;
		} else {
			mapLoadError.value = errorText(e);
		}
	}
	saveState.value = "saved";
}

function scheduleSave() {
	saveState.value = "pending";
	if (saveTimer !== null) {
		clearTimeout(saveTimer);
	}
	saveTimer = setTimeout(saveMap, SaveDelay);
}

async function saveMap() {
	saveTimer = null;
	if (!canSave.value) {
		return;
	}
	saveState.value = "saving";
	try {
		const blob = new Blob([serializeMap(map.value)], { type: "application/json" });
		await machineStore.upload({ filename: RegisterMapFile, content: blob }, false, false, false);
		if (saveState.value === "saving") {			// not changed again meanwhile
			saveState.value = "saved";
		}
	} catch (e) {
		saveState.value = "error";
		notify(`Saving the register names failed: ${errorText(e)}`, "error");
	}
}

function entryOf(index: number): RegisterEntry | undefined {
	return map.value.entries[addressLabel(table.value, index)];
}

function formatOf(index: number): RegisterFormat {
	return entryOf(index)?.format ?? "int";
}

function change(index: number, entryChange: Partial<RegisterEntry>) {
	updateEntry(map.value, table.value, index, entryChange);
	scheduleSave();
}

function setName(index: number, name: string | null) {
	change(index, { name: name ?? "" });
}

function setFormat(index: number, format: RegisterFormat) {
	change(index, { format, length: (format === "ascii") ? (entryOf(index)?.length ?? 1) : undefined });
}

function setAsciiLength(index: number, length: string | number) {
	change(index, { length: Number(length) });
}

function setByteSwapped(on: boolean | null) {
	map.value.asciiByteSwapped = !!on;
	scheduleSave();
}

function bitTitle(index: number, bit: number): string {
	const name = entryOf(index)?.bitNames?.[bit];
	return name ? `Bit ${bit}: ${name}` : `Bit ${bit}`;
}

// ---- Writing registers ----

async function write(code: string) {
	try {
		const reply = await machineStore.sendCode(code, false, false);
		if (typeof reply === "string" && /^(error|warning)/i.test(reply.trim())) {
			notify(`${code}\n${reply.trim()}`, "error");
		}
	} catch (e) {
		notify(`${code}\n${errorText(e)}`, "error");
	}
	refreshSoon();
}

function tryWrite(makeCode: () => string): boolean {
	let code: string;
	try {
		code = makeCode();
	} catch (e) {
		notify(errorText(e), "error");
		return false;
	}
	write(code);
	return true;
}

const valueDialog = reactive({ show: false, index: 0, kind: "int" as "int" | "ascii", text: "", length: 1 });

function openValueDialog(index: number) {
	const kind = (formatOf(index) === "ascii") ? "ascii" : "int";
	valueDialog.index = index;
	valueDialog.kind = kind;
	valueDialog.length = (kind === "ascii") ? asciiFieldLength(map.value, table.value, index) : 1;
	valueDialog.text = (kind === "ascii") ? asciiOf(index) : String(toSigned(valueOf(index) ?? 0));
	valueDialog.show = true;
}

function applyValueDialog() {
	const t = table.value, d = valueDialog;
	const ok = (d.kind === "ascii")
		? tryWrite(() => writeAsciiCode(t, d.index, d.text, d.length, map.value.asciiByteSwapped))
		: tryWrite(() => {
			if (d.text.trim() === "") {
				throw new Error("enter a value");
			}
			return writeValueCode(t, d.index, Number(d.text));
		});
	if (ok) {
		d.show = false;
	}
}

const bitNamesDialog = reactive({ show: false, index: 0, names: [] as Array<string> });

function openBitNamesDialog(index: number) {
	const names = entryOf(index)?.bitNames ?? [];
	bitNamesDialog.index = index;
	bitNamesDialog.names = Array.from({ length: 16 }, (_, i) => names[i] ?? "");
	bitNamesDialog.show = true;
}

function applyBitNamesDialog() {
	change(bitNamesDialog.index, { bitNames: [...bitNamesDialog.names] });
	bitNamesDialog.show = false;
}

// ---- CSV import and export ----

const fileInput = ref<HTMLInputElement | null>(null);

async function onImportFile(event: Event) {
	const input = event.target as HTMLInputElement;
	const file = input.files?.[0];
	input.value = "";
	if (file === undefined) {
		return;
	}
	try {
		const result = importCsv(map.value, await file.text());
		scheduleSave();
		const errors = result.errors.slice(0, 5).join("\n") + ((result.errors.length > 5) ? `\n…and ${result.errors.length - 5} more` : "");
		notify(`Imported ${result.imported} row${result.imported === 1 ? "" : "s"} from ${file.name}` + (errors ? `\n${errors}` : ""),
			   (result.errors.length > 0) ? "warning" : "success", (result.errors.length > 0) ? -1 : 4000);
	} catch (e) {
		notify(`Import failed: ${errorText(e)}`, "error");
	}
}

function exportCsv() {
	const blob = new Blob([mapToCsv(map.value)], { type: "text/csv" });
	const url = URL.createObjectURL(blob);
	const a = document.createElement("a");
	a.href = url;
	a.download = "modbus-registers.csv";
	a.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- Notifications ----

const snackbar = reactive({ show: false, text: "", color: "info", timeout: 4000 });

function notify(text: string, color: "info" | "success" | "warning" | "error" = "info", timeout = 6000) {
	snackbar.text = text;
	snackbar.color = color;
	snackbar.timeout = timeout;
	snackbar.show = true;
}

function errorText(e: unknown): string {
	return (e instanceof Error) ? e.message : String(e);
}

// ---- Lifecycle ----

watch(isConnected, (connected) => {
	if (connected) {
		loadMap();
		refreshSoon();
	} else {
		status.value = null;
		values.value = [];
	}
});

onMounted(() => {
	if (isConnected.value) {
		loadMap();
	}
	poll();
	pollTimer = setInterval(poll, PollInterval);
});

onBeforeUnmount(() => {
	if (pollTimer !== null) {
		clearInterval(pollTimer);
		pollTimer = null;
	}
	if (saveTimer !== null) {
		clearTimeout(saveTimer);
		saveMap();								// don't lose a pending change when leaving the page
	}
});
</script>
