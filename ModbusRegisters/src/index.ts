import { registerRoute } from "DuetWebControl";
import ModbusRegisters from "./ModbusRegisters.vue";

registerRoute(ModbusRegisters, {
	Plugins: {
		ModbusRegisters: {
			icon: "mdi-lan-connect",
			caption: "Modbus Registers",
			translated: true,
			path: "/Plugins/ModbusRegisters"
		}
	}
});
