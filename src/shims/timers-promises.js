// src/shims/timers-promises.js - alias for node:timers/promises.

import timers from "./timers.js";

export const { setTimeout, setImmediate, setInterval } = timers.promises;

export default timers.promises;
