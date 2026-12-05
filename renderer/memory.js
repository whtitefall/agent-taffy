// 记忆窗口：列出塔菲记得的事，可以手动加、改、删、勾掉待办、清空
const api = window.taffy.memory;
const $ = (id) => document.getElementById(id);

const KINDS = [
  ["preference", "喜好和称呼"],
  ["habit", "习惯"],
  ["path", "常用路径"],
  ["todo", "待办"],
  ["fact", "其他"],
];

let editing = null;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const child of children) node.append(child);
  return node;
}

function showError(message) {
  $("error").textContent = message || "";
  $("error").classList.toggle("hidden", !message);
}

async function call(promise) {
  const r = await promise;
  if (r && r.ok === false) showError(r.error);
  else showError("");
  return r;
}

function item(entry) {
  const row = el("div", { className: `item${entry.doneAt ? " done" : ""}` });
  if (entry.kind === "todo") {
    const box = el("input", { type: "checkbox", checked: Boolean(entry.doneAt), title: "完成" });
    box.addEventListener("change", () => call(api.complete(entry.id, box.checked)));
    row.append(box);
  }
  if (editing === entry.id) {
    const input = el("input", { type: "text", className: "edit", value: entry.text, maxLength: 300 });
    const save = el("button", { type: "button", textContent: "保存" });
    const finish = async (keep) => {
      editing = null;
      if (keep && input.value.trim() && input.value.trim() !== entry.text) await call(api.update(entry.id, input.value));
      render();
    };
    save.addEventListener("click", () => finish(true));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") finish(false);
    });
    row.append(input, save);
    setTimeout(() => input.focus(), 0);
    return row;
  }
  const date = (entry.updatedAt || entry.createdAt || "").slice(0, 10);
  const text = el("div", { className: "text" }, entry.text, el("div", { className: "meta", textContent: `${entry.id} · ${date}` }));
  const edit = el("button", { type: "button", textContent: "改", title: "修改" });
  edit.addEventListener("click", () => {
    editing = entry.id;
    render();
  });
  const del = el("button", { type: "button", textContent: "忘掉", title: "删除这条" });
  del.addEventListener("click", () => call(api.remove(entry.id)));
  row.append(text, edit, del);
  return row;
}

let lastSnapshot = null;
async function refresh() {
  lastSnapshot = await api.list();
  render();
}

function render() {
  const snap = lastSnapshot;
  if (!snap || !Array.isArray(snap.entries)) return;
  $("enabled").checked = snap.enabled;
  $("off-note").classList.toggle("hidden", snap.enabled);
  const list = $("list");
  list.replaceChildren();
  for (const [kind, label] of KINDS) {
    const entries = snap.entries
      .filter((e) => e.kind === kind)
      .sort((a, b) => Number(Boolean(a.doneAt)) - Number(Boolean(b.doneAt)));
    if (!entries.length) continue;
    list.append(el("h2", { textContent: `${label}（${entries.length}）` }), ...entries.map(item));
  }
  $("empty").classList.toggle("hidden", snap.entries.length > 0);
  $("clear").disabled = snap.entries.length === 0;
}

$("add-row").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("add-text").value.trim();
  if (!text) return;
  const r = await call(api.add($("add-kind").value, text));
  if (r && r.ok) $("add-text").value = "";
});
$("enabled").addEventListener("change", () => api.setEnabled($("enabled").checked));
$("clear").addEventListener("click", () => api.clear());
$("open-folder").addEventListener("click", () => api.openFolder());
api.onChange(() => refresh());
refresh();
