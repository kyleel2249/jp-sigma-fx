import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCatalogMarkdown } from '../functions/_lib/forex-strategy-catalog.js';

const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/FOREX_STRATEGY_CATALOG.md');
fs.writeFileSync(target, renderCatalogMarkdown());
console.log(`Wrote ${target}`);
