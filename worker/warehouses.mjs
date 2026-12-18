// Public, side-effect-free registry shared by the desktop and the Worker.
// The last column preserves the original mobile prompt's order and spelling.
const sites = [
  ['Logística', 'pt', 7],
  ['Negrais', 'pt', 1],
  ['Braga', 'pt', 2],
  ['Penafiel', 'pt', 3],
  ['Batalha', 'pt', 5],
  ['Coimbra', 'pt', 4],
  ['Loulé', 'pt', 6],
  ['Santiago', 'es', 8],
  ['Paris', 'pt-fr', 9],
  ['Thionville', 'pt-fr', 10],
  ['Valence', 'pt-fr', 11, 'Lyon'],
];

export const WAREHOUSES = Object.freeze(sites.map(([id]) => id));
export const MOBILE_WAREHOUSE_NAMES = Object.freeze([...sites].sort((a, b) => a[2] - b[2]).map(([id]) => id));
export const DESKTOP_WAREHOUSE_NAMES = Object.freeze(sites.map(([id, , , alias]) => alias ? id + ' / ' + alias : id));
export const FRENCH_WAREHOUSES = Object.freeze(sites.filter(([, language]) => language === 'pt-fr').map(([id]) => id));

const fold = (value) => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ')
  .trim().replace(/^[\s.:,;()[\]–—-]+|[\s.:,;()[\]–—-]+$/gu, '').replace(/\s*[/–—-]\s*/gu, '/');
const names = new Map();
for (const [id, language, , alias] of sites) {
  function add(name, label = name) {
    names.set(fold(name), Object.freeze({ id, label, language }));
  }
  add(id);
  if (alias) {
    const combined = id + ' / ' + alias;
    add(alias);
    add(combined);
    add(alias + '/' + id, combined);
  }
}

// Internal guides use the physical locality. Keep Coimbra as the only
// label and leave the historical French mobile route and prompt untouched.
names.set('logistica e producao', names.get('logistica'));
names.set('mealhada', names.get('coimbra'));

// Match the complete field only. Never infer a warehouse from a substring.
export const warehouseInfo = (value) => names.get(fold(value));
export const warehouse = (value) => warehouseInfo(value)?.id;
export function combinedLabel(first, next) {
  if (!first || first === next) return next;
  if (!next) return first;
  if (!warehouse(first) || warehouse(first) !== warehouse(next)) throw new RangeError('Armazéns distintos.');
  return DESKTOP_WAREHOUSE_NAMES[WAREHOUSES.indexOf(warehouse(first))];
}
