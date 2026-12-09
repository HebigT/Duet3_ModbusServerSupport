# Duet 3 Modbus TCP server support

Tools for the Modbus TCP server in the [HebigT/RepRapFirmware](https://github.com/HebigT/RepRapFirmware/tree/modbus-tcp) fork (branch `modbus-tcp`, RepRapFirmware 3.7.1 for the Duet 3 MB6HC). The firmware side, with its G-codes and object model, is documented in that branch's `MODBUS_TCP.md`.

## Modbus Registers plugin for DWC 3.7.1

`ModbusRegisters/` is a Duet Web Control plugin that shows the server's four register tables, gives registers readable names, and lets you write values.

- Tabs for holding registers (4x), input registers (3x), coils (0x) and discrete inputs (1x). Values refresh twice a second.
- Each row shows the 5-digit address (40004), the 0-based index ([3], the same as the PLC's `MBTU_MB_4xx[3]`), an editable **name**, the format, the value and the raw hex value.
- Register formats:
  - **Signed INT**, the default. Click the value to write a new one; -32768 to 65535 is accepted.
  - **Bits**: 16 buttons, click one to toggle that bit. The pencil button gives bits their own names, shown as tooltips.
  - **ASCII**: text over N registers. The registers after the first show which field they belong to. Click the text to write a new string, which is zero-filled to the field length. The "ASCII byte-swapped" switch sets the byte order (on = first character in the low byte, as your PLC software expects).
- Coils and discrete inputs show a checkbox to toggle.
- Search by address or name, and filter to named registers only.
- Names and formats are saved on the Duet in `0:/sys/modbus-registers.json`, so every browser sees the same names. Saving happens automatically 1.5 s after a change.
- Import and export CSV with the columns `address,name,format,length,bitNames`. Format is `int`, `bits` or `ascii`; length is the number of registers of an ASCII field; bit names are separated by `|`. Example:

  ```csv
  address,name,format,length,bitNames
  40004,PLC tick,,,
  40050,Results,bits,,Pass|Fail|Retry
  40120,Serial number,ascii,8,
  ```

All writes go through the firmware's `M260.5` command, so they appear exactly as if a macro had written them. All registers are editable, including input registers and discrete inputs, which only the Duet itself can write.

### Install

1. Open the latest successful run under **Actions → Build plugin** and download the artifact `ModbusRegisters-plugin-<commit>`.
2. Unzip it once (GitHub wraps artifacts in a zip). Inside is `ModbusRegisters-<version>.zip`.
3. In DWC go to **Settings → Plugins**, upload that ZIP, then click the plugin to start it. Turn on auto-start if you want it every time.
4. The page is under **Plugins → Modbus Registers**.

### Build and test

The plugin is built inside a DuetWebControl 3.7.1 checkout (`.github/workflows/build-plugin.yml` does this):

```sh
git clone --branch v3.7.1 https://github.com/Duet3D/DuetWebControl dwc
cd dwc && npm ci
node scripts/build-plugin.js /path/to/this/repo/ModbusRegisters
```

The logic that doesn't depend on DWC (addressing, formats, the names file, CSV, the G-codes) is in `ModbusRegisters/src/registerMap.ts` and is unit-tested with plain Node:

```sh
node --experimental-strip-types --test tests/*.test.ts
```
