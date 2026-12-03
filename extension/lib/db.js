// Tiny IndexedDB wrapper shared by the background worker and the library page.
// stores: notes {id,title,url,videoId,kind,folder,createdAt,md,shots:[{t,label,caption,img}]}, images {key,blob}, folders {id,name}

const DB_NAME = 'video-notes';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('notes', { keyPath: 'id' });
      db.createObjectStore('images', { keyPath: 'key' });
      db.createObjectStore('folders', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const db = {
  getAll: (store) => tx(store, 'readonly', (s) => req2p(s.getAll())),
  get: (store, key) => tx(store, 'readonly', (s) => req2p(s.get(key))),
  put: (store, val) => tx(store, 'readwrite', (s) => req2p(s.put(val))),
  del: (store, key) => tx(store, 'readwrite', (s) => req2p(s.delete(key))),
  async delNote(note) {
    for (const sh of note.shots || []) if (sh.img) await db.del('images', sh.img);
    await db.del('notes', note.id);
  },
};

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
