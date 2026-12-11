(() => {
  const API = window.API_BASE.replace(/\/$/, "");
  const SESSION_KEY = "cf_ai_chat_session";

  const els = {
    messages: document.getElementById("messages"),
    form: document.getElementById("composer"),
    input: document.getElementById("input"),
    send: document.getElementById("send"),
    clear: document.getElementById("clear"),
    status: document.getElementById("status"),
    memoryBox: document.getElementById("memory-box"),
    memory: document.getElementById("memory"),
  };

  // One session id per browser, kept in localStorage
  function getSessionId() {
    let id = localStorage.getItem(SESSION_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(SESSION_KEY, id);
    }
    return id;
  }

  let sessionId = getSessionId();
  let busy = false;

  function addMessage(role, text) {
    const div = document.createElement("div");
    div.className = `msg ${role}`;
    div.textContent = text;
    els.messages.appendChild(div);
    els.messages.scrollTop = els.messages.scrollHeight;
    return div;
  }

  function setBusy(value, text = "") {
    busy = value;
    els.send.disabled = value;
    els.clear.disabled = value;
    els.status.textContent = text;
  }

  function showMemory(memory) {
    els.memoryBox.hidden = !memory;
    els.memory.textContent = memory || "";
  }

  async function loadHistory() {
    try {
      const res = await fetch(`${API}/api/history?sessionId=${encodeURIComponent(sessionId)}`);
      if (!res.ok) throw new Error(await res.text());
      const data = await res.json();
      els.messages.innerHTML = "";
      for (const m of data.messages) addMessage(m.role, m.content);
      showMemory(data.memory);
    } catch (err) {
      addMessage("error", "Could not reach the API. Check API_BASE in config.js.");
    }
  }

  // Read the server sent events from a fetch response body
  async function readStream(res, onEvent) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop();
      for (const raw of events) {
        let event = "message";
        let data = "";
        for (const line of raw.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += line.slice(5).trim();
        }
        if (data) onEvent(event, JSON.parse(data));
      }
    }
  }

  async function send(text) {
    addMessage("user", text);
    const bubble = addMessage("assistant", "");
    setBusy(true, "Thinking...");

    try {
      const res = await fetch(`${API}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId, message: text }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        bubble.remove();
        addMessage("error", body.error || `Request failed (${res.status})`);
        return;
      }

      let gotDone = false;
      await readStream(res, (event, data) => {
        if (event === "token") {
          bubble.textContent += data.token;
          els.messages.scrollTop = els.messages.scrollHeight;
        } else if (event === "error") {
          addMessage("error", data.error);
        } else if (event === "done") {
          gotDone = true;
          // Every 10 messages a Workflow updates memory in the background; refresh it shortly after
          if (data.count % 10 === 0) setTimeout(loadHistory, 8000);
        }
      });
      if (!bubble.textContent) bubble.remove();
      if (!gotDone && bubble.isConnected) els.status.textContent = "Reply may be incomplete.";
    } catch (err) {
      bubble.remove();
      addMessage("error", "Network error. Please try again.");
    } finally {
      setBusy(false);
      els.input.focus();
    }
  }

  els.form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = els.input.value.trim();
    if (!text || busy) return;
    els.input.value = "";
    send(text);
  });

  els.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      els.form.requestSubmit();
    }
  });

  els.clear.addEventListener("click", async () => {
    if (busy) return;
    setBusy(true, "Clearing...");
    try {
      await fetch(`${API}/api/clear`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sessionId }),
      });
    } finally {
      // Start a fresh session id as well, so the reset is complete on both sides
      localStorage.removeItem(SESSION_KEY);
      sessionId = getSessionId();
      els.messages.innerHTML = "";
      showMemory("");
      setBusy(false);
    }
  });

  loadHistory();
})();
