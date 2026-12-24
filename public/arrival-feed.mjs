// The page's second, small socket to the relay: predictions for the few stops near the person
// (the relay's "card" feed). It sends the stop ids to watch and gets back, every poll, the
// predicted times at those stops. Predictions only: no alerts ride along (alerts:false).
// The relay reads RTD's trip feed once per poll for everyone, so this adds no RTD call.

const RECONNECT_MIN_MS = 2000;
const RECONNECT_MAX_MS = 60_000;

export function createArrivalFeed({ url, parse, onMessage, WebSocketImpl = globalThis.WebSocket }) {
  let socket = null;
  let ids = [];
  let wanted = false;
  let delay = RECONNECT_MIN_MS;
  let timer = null;

  const send = () => {
    if (socket?.readyState === 1) socket.send(JSON.stringify({ watch: ids, alerts: false }));
  };
  const open = () => {
    if (!wanted || socket || typeof WebSocketImpl !== "function") return;
    const mine = (socket = new WebSocketImpl(url));
    socket.binaryType = "blob";
    socket.addEventListener("open", () => { if (socket !== mine) return; delay = RECONNECT_MIN_MS; send(); });
    socket.addEventListener("message", async (event) => {
      const message = await parse(event.data);
      if (socket === mine && message?.kind === "stops") onMessage({ ...message, receivedAt: Date.now() });
    });
    const gone = () => {
      if (socket !== mine) return; // stopped, and perhaps started again since: the old socket's close says nothing about the new one
      socket = null;
      if (!wanted) return;
      clearTimeout(timer);
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, RECONNECT_MAX_MS);
    };
    socket.addEventListener("close", gone);
    socket.addEventListener("error", () => { try { mine.close(); } catch { /* closing anyway */ } });
  };

  return {
    /** Watch these stop ids (sent now if the socket is open, and again on every reconnect). */
    watch(next) {
      if (next.length === ids.length && next.every((id, i) => id === ids[i])) return;
      ids = [...next];
      wanted = ids.length > 0;
      if (!wanted) return this.stop();
      if (socket) send(); else open();
    },
    stop() {
      wanted = false;
      clearTimeout(timer);
      const s = socket;
      socket = null;
      ids = [];
      try { s?.close(); } catch { /* already closed */ }
    }
  };
}
