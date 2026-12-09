// An in-memory link with the device records and the configuration as the app
// keeps them (STANDARD.md 4.4): records of one mini program on routes, values
// of the account and of each record. Enough for libs/records and for pages.

const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/**
 * `gateway`/`via` are the launch's route, `device` the record it was opened
 * from, `stored` the records already there, `values` config values as
 * `{ 'account/<name>': v, 'device:<id>/<name>': v }`. `calls` lists the
 * writes: `['add', fields]`, `['update', id, patch]`, `['set', scope, name, value]`.
 */
export function recordsLink({ gateway = '', via = 'local', device = '', stored = [], values = {} } = {}) {
  const list = stored.map((record) => ({ ...record }));
  const kept = new Map(Object.entries(values));
  const calls = [];
  let next = list.length;
  const config = (scope) => ({
    get: async (name) => (kept.has(`${scope}/${name}`) ? plain(kept.get(`${scope}/${name}`)) : null),
    set: async (name, value) => {
      calls.push(['set', scope, name, plain(value)]);
      kept.set(`${scope}/${name}`, plain(value));
    },
    remove: async (name) => {
      kept.delete(`${scope}/${name}`);
    },
    all: async () =>
      Object.fromEntries(
        [...kept].filter(([key]) => key.startsWith(`${scope}/`)).map(([key, value]) => [key.slice(scope.length + 1), plain(value)])
      ),
  });
  return {
    calls,
    values: kept,
    list,
    available: true,
    gateway,
    via,
    device,
    network: ['tcp'],
    has: () => true,
    supports: () => true,
    devices: {
      list: async () => list.map(plain),
      get: async (id) => plain(list.find((record) => record.id === id) ?? null),
      add: async (fields) => {
        calls.push(['add', plain(fields)]);
        const record = { v: 1, id: `r${++next}`, plugin: 'p', room: '', gateway: via === 'cloud' ? '' : gateway, ...plain(fields) };
        if (via === 'cloud') record.via = 'cloud';
        list.push(record);
        return plain(record);
      },
      update: async (id, patch) => {
        calls.push(['update', id, plain(patch)]);
        const record = list.find((item) => item.id === id);
        Object.assign(record, plain(patch));
        return plain(record);
      },
      remove: async (id) => {
        calls.push(['remove', id]);
        list.splice(list.findIndex((item) => item.id === id), 1);
      },
    },
    config: Object.assign(config('account'), { device: (id) => config(`device:${id}`) }),
  };
}

export const record = (id, hints, extra = {}) => ({ v: 1, id, plugin: 'p', name: id, gateway: '', room: '', hints, ...extra });
