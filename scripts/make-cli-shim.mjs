#!/usr/bin/env node
// Generates dist/mup.js so the documented `node dist/mup.js <command>` entry keeps working
// after a clean build (tsc only emits index.js). P1 will replace this with a single-file bundle.
import { chmodSync, writeFileSync } from "node:fs";

const target = new URL("../dist/mup.js", import.meta.url);
writeFileSync(target, "#!/usr/bin/env node\nimport \"./index.js\";\n", { mode: 0o755 });
chmodSync(target, 0o755);
