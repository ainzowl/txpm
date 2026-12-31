// src/shims/set-immediate.js - global setImmediate/clearImmediate provider.

import { setImmediateShim, clearImmediateShim } from "./timers.js";

export const setImmediate = setImmediateShim;
export const clearImmediate = clearImmediateShim;

export default setImmediateShim;
