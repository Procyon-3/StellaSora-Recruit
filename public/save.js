// Each draw is one IndexedDB transaction. Concurrent tabs serialize on the same stores.
const Save = (() => {
  let opening;
  function db() {
    if (!opening)
      opening = new Promise((resolve, reject) => {
                  const request = indexedDB.open("stella-sora-cn-recruitment", 1);
                  request.onupgradeneeded = () => {
                    const db = request.result;
                    db.createObjectStore("player");
                    const history = db.createObjectStore("history", {keyPath: "seq", autoIncrement: true});
                    history.createIndex("group", "group");
                  };
                  request.onsuccess = () => {
                    const database = request.result;
                    database.onversionchange = () => {
                      database.close();
                      opening = null;
                    };
                    resolve(database);
                  };
                  request.onerror = () => reject(request.error);
                }).catch(error => {
        opening = null;
        throw error;
      });
    return opening;
  }
  async function transact(action) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(
          action ? ["player", "history"] : ["player"], action ? "readwrite" : "readonly");
      const player = tx.objectStore("player");
      const request = player.get(1);
      let result, failure;
      request.onsuccess = () => {
        const state = request.result || Recruitment.newState();
        try {
          if (action) {
            result = action(state);
            for (const card of result.cards || []) tx.objectStore("history").add(card);
            player.put(state, 1);
          } else
            result = state;
        } catch (error) {
          failure = error;
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure || tx.error || Error("本地存档写入失败"));
    });
  }
  async function history(group, page, size = 5) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const tx = database.transaction("history");
      const index = tx.objectStore("history").index("group");
      const range = IDBKeyRange.only(group);
      const count = index.count(range);
      const rows = [];
      let pages;
      count.onsuccess = () => {
        pages = Math.max(1, Math.ceil(count.result / size));
        page = Math.max(1, Math.min(page, pages));
        let skip = (page - 1) * size;
        const request = index.openCursor(range, "prev");
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          if (skip) {
            cursor.advance(skip);
            skip = 0;
            return;
          }
          rows.push(cursor.value);
          if (rows.length < size) cursor.continue();
        };
      };
      tx.oncomplete = () => resolve({rows, page, pages});
      tx.onabort = () => reject(tx.error);
    });
  }
  async function allHistory() {
    const database = await db();
    return new Promise((resolve, reject) => {
      const tx = database.transaction("history");
      const request = tx.objectStore("history").getAll();
      tx.oncomplete = () => resolve(request.result || []);
      tx.onabort = () => reject(tx.error);
    });
  }
  async function clearAll() {
    const database = await db();
    const fresh = Recruitment.newState();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(["player", "history"], "readwrite");
      tx.objectStore("history").clear();
      tx.objectStore("player").put(fresh, 1);
      tx.oncomplete = () => resolve(fresh);
      tx.onabort = () => reject(tx.error || Error("本地存档清空失败"));
    });
  }
  return {transact, history, allHistory, clearAll};
})();
