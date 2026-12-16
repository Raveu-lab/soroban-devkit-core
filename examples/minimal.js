const { ArgEncoder } = require("../dist");

const encoder = new ArgEncoder();
const args = encoder.encodeArgs([42, true, "hello"]);

console.log(args.map((arg) => arg.switch().name));