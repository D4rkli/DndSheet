/* global Telegram, bootstrap */

const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
}

const API_BASE = (window.location.origin || ""); // same host as backend static

function tgInitData() {
  return tg?.initData || "";
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("Content-Type", "application/json");
  const init = tgInitData();
  if (init) headers.set("X-TG-INIT-DATA", init);

  const res = await fetch(`${API_BASE}/api${path}`, {
    ...options,
    headers,
    credentials: "include",
  });
  if (res.status === 401 && !init) {
    location.href = "login.html";
    return new Promise(() => {}); // navigating away; stop the caller silently
  }
  if (res.status === 402) {
    subscriptionModal?.show();
    throw new Error("Эта функция доступна по подписке");
  }
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`API ${res.status}: ${txt}`);
  }
  return res.json();
}

const el = (id) => document.getElementById(id);

const state = {
  me: null,
  characters: [],
  chId: null,
  sheet: null,
  templates: [],
  activeTemplateId: null,
  campaigns: [],
  battleRound: 1,
  battleLog: [],
  inBattle: false,
};

const DEFAULT_TABS = [
  "main",
  "stats",
  "inv",
  "spells",
  "abilities",
  "passive-abilities",
  "states",
  "summons",
  "equip",
  "custom",
];

function loadActiveTemplateId() {
  const raw = localStorage.getItem("activeTemplateId");
  const id = raw ? Number(raw) : null;
  return Number.isFinite(id) ? id : null;
}

function setActiveTemplateId(id) {
  state.activeTemplateId = id;
  if (id) localStorage.setItem("activeTemplateId", String(id));
  else localStorage.removeItem("activeTemplateId");
  applyTemplateToUI();
}

function activeTabs() {
  const base =
    (state.sheet?.template?.config?.tabs &&
      Array.isArray(state.sheet.template.config.tabs) &&
      state.sheet.template.config.tabs.length)
      ? state.sheet.template.config.tabs
      : DEFAULT_TABS;

  const known = DEFAULT_TABS.filter(tab => base.includes(tab));
  return known.length ? known : DEFAULT_TABS;
}

function applyTemplateToUI() {
  const allowed = new Set(activeTabs());

  document.querySelectorAll("#tabs .nav-link").forEach((b) => {
    const tab = b.dataset.tab;
    const show = allowed.has(tab);
    b.closest("li")?.classList.toggle("d-none", !show);
  });

  const cur = document.querySelector("#tabs .nav-link.active")?.dataset?.tab;
  if (cur && !allowed.has(cur)) {
    tabSwitch(activeTabs()[0]);
  } else {
    updateFab();
  }
}

function tabsCheckboxesHtml(checkedTabs) {
  const checked = new Set(checkedTabs || DEFAULT_TABS);
  return DEFAULT_TABS
    .map(
      (t) =>
        `<div class="form-check">
          <input class="form-check-input" type="checkbox" id="tpl_tab_${t}" ${checked.has(t) ? "checked" : ""}>
          <label class="form-check-label" for="tpl_tab_${t}">${document.querySelector(`#tabs [data-tab="${t}"] span`).textContent}</label>
        </div>`
    )
    .join("");
}

async function renderTemplatesModal() {
  // список
  const root = el("templatesList");
  root.innerHTML = "";
  if (!state.templates || state.templates.length === 0) {
    root.innerHTML = `<div class="muted">Шаблонов нет. Создай ниже.</div>`;
  } else {
    state.templates.forEach((t) => {
      const row = document.createElement("div");
      row.className = "item";
      row.innerHTML = `
        <div class="item-title">${escapeHtml(t.name)}</div>
        <div class="item-sub">Вкладки: ${(t.config?.tabs || DEFAULT_TABS).join(", ")}</div>
        <div class="item-actions d-flex gap-2">
          <button class="btn btn-sm ${t.id === state.activeTemplateId ? "btn-light" : "btn-outline-light"}" data-act="apply">${t.id === state.activeTemplateId ? "Активен" : "Применить"}</button>
          <button class="btn btn-sm btn-outline-danger" data-act="delete">Удалить</button>
        </div>
      `;
      row.querySelector("button[data-act='apply']").addEventListener("click", async () => {
        // apply to current character (server) if selected, so template is attached to sheet
        const id = currentChId();
        if (id) {
          await api(`/characters/${id}/apply-template`, { method: 'POST', body: JSON.stringify({ template_id: t.id }) });
          await loadSheet(false);
        }
        setActiveTemplateId(t.id);
        renderTemplatesModal();
      });
      row.querySelector("button[data-act='delete']").addEventListener("click", async () => {
        if (!confirm(`Удалить шаблон ‘${t.name}’?`)) return;
        await api(`/templates/${t.id}`, { method: "DELETE" });
        await loadTemplates();
        await renderTemplatesModal();
      });
      root.appendChild(row);
    });
  }

  // чекбокс вкладок для создания
  el("tplTabs").innerHTML = tabsCheckboxesHtml(DEFAULT_TABS);
}

async function renderCampaignsModal() {
  const root = el("campaignsList");
  root.innerHTML = "";
  if (!state.campaigns || state.campaigns.length === 0) {
    root.innerHTML = `<div class="muted">Кампаний нет. Создай или присоединись по коду ниже.</div>`;
    return;
  }

  state.campaigns.forEach((c) => {
    const row = document.createElement("div");
    row.className = "item";
    const membersHtml = c.is_dm
      ? `
        <div class="item-sub">Игроки: ${c.members.length ? c.members.map((m) => escapeHtml(m.name)).join(", ") : "пока никого"}</div>
        <div class="item-sub d-flex align-items-center gap-2">
          <span>Код приглашения: <code>${escapeHtml(c.invite_code)}</code></span>
          <button class="btn btn-sm btn-outline-light" data-act="copy">Копировать</button>
        </div>
      `
      : "";
    row.innerHTML = `
      <div class="item-title">${escapeHtml(c.name)}</div>
      <div class="item-sub">${c.is_dm ? "Вы — ДМ" : "Вы — игрок"}</div>
      ${membersHtml}
      <div class="item-actions d-flex gap-2">
        <button class="btn btn-sm btn-outline-danger" data-act="${c.is_dm ? "delete" : "leave"}">${c.is_dm ? "Удалить" : "Выйти"}</button>
      </div>
    `;

    if (c.is_dm) {
      row.querySelector("button[data-act='copy']").addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(c.invite_code);
          setStatus("Код скопирован ✅");
        } catch {
          alert(c.invite_code);
        }
      });
      row.querySelector("button[data-act='delete']").addEventListener("click", async () => {
        if (!confirm(`Удалить кампанию «${c.name}»? Персонажи не удалятся, только отвяжутся от неё.`)) return;
        await api(`/campaigns/${c.id}`, { method: "DELETE" });
        await loadCampaigns();
        await renderCampaignsModal();
        await loadCharacters();
      });
    } else {
      row.querySelector("button[data-act='leave']").addEventListener("click", async () => {
        if (!confirm(`Выйти из кампании «${c.name}»?`)) return;
        await api(`/campaigns/${c.id}/leave`, { method: "DELETE" });
        await loadCampaigns();
        await renderCampaignsModal();
        await loadSheet(false);
      });
    }

    root.appendChild(row);
  });
}

let lastKnownUnreadTotal = 0;

function totalUnreadMessages() {
  return (state.campaigns || []).reduce((sum, c) => sum + (c.unread_count || 0), 0);
}

function syncKnownUnreadTotal() {
  lastKnownUnreadTotal = totalUnreadMessages();
}

function wireMessagesPolling() {
  syncKnownUnreadTotal();

  setInterval(async () => {
    if (document.hidden) return;
    try {
      await loadCampaigns();
      const nextUnread = totalUnreadMessages();
      if (nextUnread > lastKnownUnreadTotal) {
        showBattleToast("📨 Новое сообщение от ДМ", "success");
      }
      lastKnownUnreadTotal = nextUnread;
    } catch (e) {
      console.error("Messages poll failed:", e);
    }
  }, 15000);
}

function renderMessagesBadge() {
  const badge = el("msgBadge");
  if (!badge) return;
  const total = (state.campaigns || []).reduce((sum, c) => sum + (c.unread_count || 0), 0);
  if (total > 0) {
    badge.textContent = total > 99 ? "99+" : String(total);
    badge.classList.remove("d-none");
  } else {
    badge.classList.add("d-none");
  }
}

function populateMessageTargets(campaignId) {
  const targetSel = el("msgTargetSelect");
  if (!targetSel) return;
  const campaign = (state.campaigns || []).find((c) => c.id === Number(campaignId));
  targetSel.innerHTML = `<option value="">Всей кампании</option>`;
  (campaign?.members || []).forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.user_id;
    opt.textContent = m.name;
    targetSel.appendChild(opt);
  });
}

async function renderMessagesModal() {
  const dmCampaigns = (state.campaigns || []).filter((c) => c.is_dm);
  const composeSection = el("msgComposeSection");
  if (composeSection) {
    composeSection.classList.toggle("d-none", dmCampaigns.length === 0);
  }
  if (dmCampaigns.length > 0) {
    const campSel = el("msgCampaignSelect");
    campSel.innerHTML = dmCampaigns.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
    populateMessageTargets(campSel.value);
  }

  const root = el("messagesList");
  root.innerHTML = `<div class="muted">Загрузка…</div>`;

  const myCampaigns = state.campaigns || [];
  if (myCampaigns.length === 0) {
    root.innerHTML = `<div class="muted">Ты не состоишь ни в одной кампании.</div>`;
    return;
  }

  const perCampaign = await Promise.all(
    myCampaigns.map(async (c) => {
      const messages = await api(`/campaigns/${c.id}/messages`);
      return messages.map((m) => ({ ...m, campaignId: c.id, campaignName: c.name }));
    })
  );
  const all = perCampaign.flat().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  root.innerHTML = "";
  if (all.length === 0) {
    root.innerHTML = `<div class="muted">Сообщений пока нет.</div>`;
  } else {
    all.forEach((m) => {
      const row = document.createElement("div");
      row.className = `item message-item${m.is_unread ? " is-unread" : ""}`;
      const who = m.target_name ? `лично ${escapeHtml(m.target_name)}` : "всей кампании";
      const time = new Date(m.created_at).toLocaleString();
      row.innerHTML = `
        <div class="item-head">
          <div class="min-w-0">
            <div class="item-title">
              ${m.is_unread ? `<span class="message-unread-dot" title="Непрочитано"></span>` : ""}
              <span>${escapeHtml(m.campaignName)}</span>
            </div>
            <div class="item-sub">${escapeHtml(m.sender_name)} → ${who} · ${escapeHtml(time)}</div>
            <div class="item-sub">${escapeHtml(m.text)}</div>
          </div>
          <button class="btn btn-sm btn-outline-light message-delete-btn" type="button" data-msg-campaign="${m.campaignId}" data-msg-id="${m.id}" title="Удалить у себя" aria-label="Удалить сообщение у себя">
            <i class="bi bi-x-lg"></i>
          </button>
        </div>
      `;
      root.appendChild(row);
    });
  }

  // отмечаем прочитанным всё, что видели в этой сессии просмотра
  await Promise.all(myCampaigns.map((c) => api(`/campaigns/${c.id}/messages/read`, { method: "POST" })));
  await loadCampaigns();
  syncKnownUnreadTotal();
}

el("messagesList")?.addEventListener("click", async (e) => {
  const btn = e.target.closest(".message-delete-btn");
  if (!btn) return;

  const campaignId = btn.getAttribute("data-msg-campaign");
  const msgId = btn.getAttribute("data-msg-id");
  if (!campaignId || !msgId) return;

  await api(`/campaigns/${campaignId}/messages/${msgId}`, { method: "DELETE" });
  btn.closest(".message-item")?.remove();
});

// ===== Group battle (shared combat within a campaign)

function updateGroupBattleTabVisibility() {
  const tabBtn = el("combatInnerTabGroup");
  if (!tabBtn) return;
  const campaignId = state.sheet?.character?.campaign_id;
  tabBtn.classList.toggle("d-none", !campaignId);
  if (!campaignId && tabBtn.classList.contains("active")) setCombatInnerTab("actions");
  if (campaignId) {
    renderGroupBattlePanel();
  }
}

function getCombatInnerTabActive() {
  return document.querySelector(".combat-inner-tab.active")?.getAttribute("data-combat-inner-tab");
}

async function renderGroupBattlePanel() {
  const campaignId = state.sheet?.character?.campaign_id;
  const startEl = el("groupBattleStart");
  const idleEl = el("groupBattleIdle");
  const activeEl = el("groupBattleActive");
  if (!campaignId || !startEl || !idleEl || !activeEl) return;

  const campaign = (state.campaigns || []).find((c) => c.id === campaignId);
  const isDm = !!campaign?.is_dm;

  const battle = await api(`/campaigns/${campaignId}/battle`);

  if (!battle) {
    activeEl.classList.add("d-none");
    if (isDm) {
      idleEl.classList.add("d-none");
      startEl.classList.remove("d-none");
      const chars = await api(`/campaigns/${campaignId}/characters`);
      const listEl = el("groupBattleCharList");
      listEl.innerHTML = chars
        .map(
          (c) => `
        <div class="form-check">
          <input class="form-check-input" type="checkbox" value="${c.id}" id="gbchar_${c.id}" checked>
          <label class="form-check-label" for="gbchar_${c.id}">${escapeHtml(c.name)} (${escapeHtml(c.owner_name)})</label>
        </div>
      `
        )
        .join("");
    } else {
      startEl.classList.add("d-none");
      idleEl.classList.remove("d-none");
    }
    return;
  }

  startEl.classList.add("d-none");
  idleEl.classList.add("d-none");
  activeEl.classList.remove("d-none");

  el("groupBattleRoundBadge").textContent = `Раунд ${battle.round}`;
  el("btnEndGroupBattle").classList.toggle("d-none", !isDm);

  const myOwnedIds = new Set((state.characters || []).filter((c) => c.is_own).map((c) => c.id));
  const canAdvance = isDm || myOwnedIds.has(battle.current_turn_character_id);
  el("btnGroupNextTurn").disabled = !canAdvance;

  const listEl = el("groupBattleList");
  listEl.innerHTML = battle.participants
    .map((p) => {
      const bars =
        "hp" in p
          ? `
        <div class="item-sub">HP ${p.hp}/${p.hp_max} · Mana ${p.mana}/${p.mana_max} · Energy ${p.energy}/${p.energy_max}</div>
      `
          : `<div class="item-sub muted">Ресурсы скрыты</div>`;
      return `
        <div class="item${p.is_current_turn ? " is-current-turn" : ""}">
          <div class="item-title">${p.is_current_turn ? "▶ " : ""}${escapeHtml(p.name)}</div>
          ${bars}
        </div>
      `;
    })
    .join("");
}

el("btnStartGroupBattle")?.addEventListener("click", async () => {
  const campaignId = state.sheet?.character?.campaign_id;
  if (!campaignId) return;
  const characterIds = Array.from(document.querySelectorAll("#groupBattleCharList input:checked")).map((el) => Number(el.value));
  if (characterIds.length === 0) return alert("Выбери хотя бы одного персонажа");
  const revealResources = el("groupBattleReveal").checked;
  await api(`/campaigns/${campaignId}/battle`, {
    method: "POST",
    body: JSON.stringify({ character_ids: characterIds, reveal_resources: revealResources }),
  });
  await renderGroupBattlePanel();
});

el("btnGroupNextTurn")?.addEventListener("click", async () => {
  const campaignId = state.sheet?.character?.campaign_id;
  if (!campaignId) return;
  await api(`/campaigns/${campaignId}/battle/next-turn`, { method: "POST" });
  await renderGroupBattlePanel();
});

el("btnEndGroupBattle")?.addEventListener("click", async () => {
  const campaignId = state.sheet?.character?.campaign_id;
  if (!campaignId) return;
  if (!confirm("Закончить общий бой?")) return;
  await api(`/campaigns/${campaignId}/battle`, { method: "DELETE" });
  await renderGroupBattlePanel();
});

function wireGroupBattlePolling() {
  setInterval(() => {
    if (document.hidden) return;
    if (getCombatInnerTabActive() !== "group") return;
    if (!state.sheet?.character?.campaign_id) return;
    renderGroupBattlePanel().catch((e) => console.error("Group battle poll failed:", e));
  }, 6000);
}

el("btnCreateTpl")?.addEventListener("click", async () => {
  const name = el("tplName").value.trim();
  if (!name) return alert("Название шаблона обязательно");

  const tabs = DEFAULT_TABS.filter((t) => document.getElementById(`tpl_tab_${t}`)?.checked);
  if (tabs.length === 0) return alert("Выбери хотя бы одну вкладку");

  let config = { tabs, version: 1 };

  // Optional: JSON that contains {custom_sections:[...]} or any other keys
  const raw = document.getElementById("tplCustomSections")?.value?.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        config = { ...config, ...parsed };
      }
    } catch {
      return alert("JSON в ‘Кастомные поля’ не распарсился. Оставь пустым или проверь скобки/кавычки.");
    }
  }

  await api(`/templates`, { method: "POST", body: JSON.stringify({ name, config }) });
  el("tplName").value = "";
  const tcs = document.getElementById("tplCustomSections");
  if (tcs) tcs.value = "";
  await loadTemplates();
  await renderTemplatesModal();
});

function setStatus(text) {
  if (text.endsWith("✅")) {
    showBattleToast(text.replace("✅", "").trim(), "success");
    return;
  }
  el("statusText").textContent = text;
}

function setConnectionState(stateName) {
  const dot = el("statusDot");
  if (!dot) return;
  dot.title = ({ ok: "Подключено", error: "Нет подключения" })[stateName] || "Подключение…";
  dot.classList.remove("status-dot--connecting", "status-dot--ok", "status-dot--error");
  dot.classList.add(`status-dot--${stateName}`);
}

function currentChId() {
  const v = document.getElementById("characterSelect")?.value;

  // пусто/нет/“null”
  if (!v || v === "null" || v === "undefined") return null;

  const id = Number(v);
  return Number.isFinite(id) && id > 0 ? id : null;
}

function requireCharacterId() {
  const id = currentChId();
  if (!id) {
    alert("Сначала выбери персонажа в списке или создай нового 🙂");
    return null;
  }
  return id;
}

function intOrNull(v) {
  if (v === "" || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function buildCostString({ hp, mana, energy }) {
  const parts = [];
  const push = (k, v) => {
    const s = String(v || "").trim();
    if (s) parts.push(`${k}:${s}`);
  };
  push("hp", hp);
  push("mana", mana);
  push("energy", energy);
  return parts.join(", ");
}

function parseCostParts(costStr) {
  const out = { hp: "", mana: "", energy: "" };
  const raw = String(costStr || "").trim();
  if (!raw) return out;

  raw.split(/[,;\n]+/).map(x => x.trim()).filter(Boolean).forEach(part => {
    const m = part.match(/^(hp|mana|energy)\s*[:=]?\s*(.+)$/i);
    if (!m) return;
    out[m[1].toLowerCase()] = m[2].trim();
  });
  return out;
}

function parseRatio(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return 0;

  // 50%
  if (s.endsWith("%")) {
    const n = Number(s.slice(0, -1).trim().replace(",", "."));
    return Number.isFinite(n) ? n / 100 : 0;
  }

  // 1/3
  if (s.includes("/")) {
    const [a, b] = s.split("/").map(x => Number(x.trim().replace(",", ".")));
    if (Number.isFinite(a) && Number.isFinite(b) && b !== 0) return a / b;
  }

  // x2, 2x, ×2
  if (s.includes("x") || s.includes("×")) {
    const n = Number(s.replace(/[x×]/g, "").trim().replace(",", "."));
    if (Number.isFinite(n)) return n;
  }

  // 0.25 / целое число
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

function calcSummonStats(ch, summon) {
  const hp = Math.round((ch.hp_max || 0) * parseRatio(summon.hp_ratio));
  const mana = Math.round((ch.mana_max || 0) * parseRatio(summon.mana_ratio));
  const energy = Math.round((ch.energy_max || 0) * parseRatio(summon.energy_ratio));

  const atk = Math.round((ch.attack || 0) * parseRatio(summon.attack_ratio));
  const def = Math.round((ch.defense || 0) * parseRatio(summon.defense_ratio));

  const initiative = Math.round((ch.initiative || 0) * parseRatio(summon.initiative_ratio));
  const luck = Math.round((ch.luck || 0) * parseRatio(summon.luck_ratio));
  const steps = Math.round((ch.steps || 0) * parseRatio(summon.steps_ratio));

  // пока базу дальности берём от steps персонажа (логично как “клетки/метры”),
  // если у тебя будет отдельный stat "attack_range" — поменяем на него.
  const attackRange = Math.round((ch.steps || 0) * parseRatio(summon.attack_range_ratio));

  const count = Math.max(1, Number(summon.count || 1));
  return { hp, mana, energy, atk, def, initiative, luck, steps, attackRange, count };
}

function openSummonModal(existing = null) {
  const isEdit = !!existing;
  const title = isEdit ? "Редактировать призыв" : "Добавить призыв";

  openModal(
    title,
    `
      <label class="form-label">Название</label>
      <input id="m_name" class="form-control" />

      <label class="form-label mt-2">Описание</label>
      <textarea id="m_desc" class="form-control" rows="3"></textarea>

      <div class="row g-2 mt-1">
        <div class="col-6">
          <label class="form-label">Длительность</label>
          <input id="m_duration" class="form-control" placeholder="напр. 3 хода" />
        </div>
        <div class="col-6">
          <label class="form-label">Количество</label>
          <input id="m_count" type="number" class="form-control" min="1" value="1" />
        </div>
      </div>

      <div class="row g-2 mt-2">
        <div class="col-4">
          <label class="form-label">HP доля</label>
          <input id="m_hp_ratio" class="form-control" placeholder="50%, 1/3, 3x-5" />
        </div>
        <div class="col-4">
          <label class="form-label">ATK доля</label>
          <input id="m_atk_ratio" class="form-control" placeholder="25%, 2x, 10%+x" />
        </div>
        <div class="col-4">
          <label class="form-label">DEF доля</label>
          <input id="m_def_ratio" class="form-control" placeholder="1/4, 15%, 5" />
        </div>
      </div>
      <div class="row g-2 mt-2">
      
      <div class="col-6">
        <label class="form-label">Мана доля</label>
        <input id="m_mana_ratio" class="form-control" placeholder="0, 1/4, 50%" />
      </div>
      <div class="col-6">
        <label class="form-label">Энергия доля</label>
        <input id="m_energy_ratio" class="form-control" placeholder="0, 1/4, 50%" />
      </div>
    </div>
    
    <div class="row g-2 mt-2">
      <div class="col-4">
        <label class="form-label">Инициатива доля</label>
        <input id="m_initiative_ratio" class="form-control" placeholder="0, 1/2, 100%" />
      </div>
      <div class="col-4">
        <label class="form-label">Удача доля</label>
        <input id="m_luck_ratio" class="form-control" placeholder="0, 1/2, 100%" />
      </div>
      <div class="col-4">
        <label class="form-label">Шаги доля</label>
        <input id="m_steps_ratio" class="form-control" placeholder="0, 1/2, 100%" />
      </div>
    </div>
    
    <div class="row g-2 mt-2">
      <div class="col-12">
        <label class="form-label">Дальность атаки доля</label>
        <input id="m_attack_range_ratio" class="form-control" placeholder="0, 1/2, 100%" />
        <div class="hint">Считается от шагов персонажа.</div>
      </div>
    </div>

      <div id="m_preview" class="hint mt-2"></div>
    `,
    async () => {
      const id = requireCharacterId();
      if (!id) return;

      const payload = {
        name: el("m_name").value,
        description: el("m_desc").value,
        duration: el("m_duration").value,
        count: Number(el("m_count").value || 1),
        hp_ratio: el("m_hp_ratio").value,
        attack_ratio: el("m_atk_ratio").value,
        defense_ratio: el("m_def_ratio").value,
        mana_ratio: el("m_mana_ratio").value,
        energy_ratio: el("m_energy_ratio").value,
        initiative_ratio: el("m_initiative_ratio").value,
        luck_ratio: el("m_luck_ratio").value,
        steps_ratio: el("m_steps_ratio").value,
        attack_range_ratio: el("m_attack_range_ratio").value,
      };

      const base = `/characters/${id}/summons`;
      const path = isEdit ? `${base}/${existing.id}` : base;
      const method = isEdit ? "PATCH" : "POST";

      await api(path, { method, body: JSON.stringify(payload) });
      await loadSheet(false);
    }
  );

  const ch = state.sheet?.character || {};
  const updatePreview = () => {
    const tmp = {
      hp_ratio: el("m_hp_ratio").value,
      attack_ratio: el("m_atk_ratio").value,
      defense_ratio: el("m_def_ratio").value,
      count: Number(el("m_count").value || 1),
    };
    const r = calcSummonStats(ch, tmp);
    el("m_preview").textContent =
      `Итого: HP ${r.hp} · Mana ${r.mana} · Energy ${r.energy} · ` +
      `ATK ${r.atk} · DEF ${r.def} · Ini ${r.initiative} · Luck ${r.luck} · ` +
      `Steps ${r.steps} · Range ${r.attackRange} · x${r.count}`;
  };

  ["m_hp_ratio","m_mana_ratio","m_energy_ratio","m_atk_ratio","m_def_ratio",
   "m_initiative_ratio","m_luck_ratio","m_steps_ratio","m_attack_range_ratio","m_count"
  ].forEach(id => el(id).addEventListener("input", updatePreview));

  if (existing) {
    el("m_name").value = existing.name || "";
    el("m_desc").value = existing.description || "";
    el("m_duration").value = existing.duration || "";
    el("m_count").value = String(existing.count ?? 1);
    el("m_hp_ratio").value = existing.hp_ratio || "1/3";
    el("m_atk_ratio").value = existing.attack_ratio || "1/2";
    el("m_def_ratio").value = existing.defense_ratio || "1/4";
    el("m_mana_ratio").value = existing?.mana_ratio ?? "0";
    el("m_energy_ratio").value = existing?.energy_ratio ?? "0";
    el("m_initiative_ratio").value = existing?.initiative_ratio ?? "0";
    el("m_luck_ratio").value = existing?.luck_ratio ?? "0";
    el("m_steps_ratio").value = existing?.steps_ratio ?? "0";
    el("m_attack_range_ratio").value = existing?.attack_range_ratio ?? "0";
  } else {
    el("m_hp_ratio").value = "1/3";
    el("m_atk_ratio").value = "1/2";
    el("m_def_ratio").value = "1/4";
  }

  updatePreview();
}

el("btnAddSummon")?.addEventListener("click", () => openSummonModal());

function evalCostExpr(res, expr, character, level) {
  const maxBase = Number(character?.[`${res}_max`] ?? 0) || 0;
  // запятая как десятичный разделитель (0,3) — приводим к точке до разбора
  const s = String(expr || "").toLowerCase().replaceAll(" ", "").replaceAll(",", ".");
  if (!s) return 0;

  const tokens = s.match(/[+-]?[^+-]+/g) || [];
  let total = 0;

  for (let t of tokens) {
    if (!t) continue;

    let sign = 1;
    if (t[0] === "+") t = t.slice(1);
    else if (t[0] === "-") { sign = -1; t = t.slice(1); }

    if (!t) continue;

    let val = null;

    const perc = t.match(/^(\d+(?:\.\d+)?)%$/);
    if (perc) {
      val = Math.round(maxBase * (Number(perc[1]) / 100));
    } else if (t.match(/^\d+\/\d+$/)) {
      const [a, b] = t.split("/").map(Number);
      if (b !== 0) val = Math.round(maxBase * (a / b));
    } else if (t.match(/^\d+(?:\.\d+)?x$/)) {
      val = Math.round(Number(t.replace("x", "")) * level);
    } else if (t === "x") {
      val = level;
    } else if (t.match(/^\d+\.\d+$/)) {
      // дробное число без % и без x — доля от максимума (0.3 = 30% от max)
      val = Math.round(maxBase * Number(t));
    } else if (t.match(/^\d+$/)) {
      // целое число — как и раньше, буквальное количество (мана: 5 = 5 маны)
      val = Math.round(Number(t));
    }

    if (val === null) continue;
    total += sign * val;
  }

  return total;
}

function parseCost(costStr, character) {
  const level = Number(character?.level || 1);
  const raw = String(costStr || "")
    .toLowerCase()
    .replaceAll("мана", "mana")
    .replaceAll("хп", "hp")
    .replaceAll("здоровье", "hp")
    .replaceAll("энергия", "energy")
    .replaceAll("энер", "energy")
    .trim();

  const result = { hp: 0, mana: 0, energy: 0 };
  if (!raw) return result;

  const parts = raw.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);

  for (const part of parts) {
    const m = part.match(/^(hp|mana|energy)\s*([:=])?\s*(.+)$/);
    if (!m) continue;
    const res = m[1];
    const expr = m[3];
    const value = evalCostExpr(res, expr, character, level);
    if (Number.isFinite(value)) result[res] += value;
  }

  return result;
}

async function applyCostToCharacter(costStr, sourceName = "Способность", apCost = 0) {
  const id = currentChId();
  if (!id || !state.sheet?.character) return;

  const ch = state.sheet.character;
  const delta = parseCost(costStr, ch);
  const ap = Math.max(0, Number(apCost) || 0);

  const hp = Number(ch.hp || 0);
  const mana = Number(ch.mana || 0);
  const energy = Number(ch.energy || 0);
  const apInput = el("f_ap_current");
  const apCurrent = Number(apInput?.value || 0);

  if (delta.hp > hp) {
    showBattleError("Недостаточно HP");
    return;
  }
  if (delta.mana > mana) {
    showBattleError("Недостаточно маны");
    return;
  }
  if (delta.energy > energy) {
    showBattleError("Недостаточно энергии");
    return;
  }
  if (ap > apCurrent) {
    showBattleError("Недостаточно очков действия");
    return;
  }

  const payload = {};
  if (delta.hp) payload.hp = hp - delta.hp;
  if (delta.mana) payload.mana = mana - delta.mana;
  if (delta.energy) payload.energy = energy - delta.energy;

  if (Object.keys(payload).length === 0 && !ap) return;

  appendBattleLog(
    `✨ ${sourceName}:` +
    `${delta.hp ? ` HP -${delta.hp}` : ""}` +
    `${delta.mana ? ` Mana -${delta.mana}` : ""}` +
    `${delta.energy ? ` Energy -${delta.energy}` : ""}` +
    `${ap ? ` AP -${ap}` : ""}`
  );

  showBattleToast(`${sourceName}: действие применено`, "success");

    if (delta.hp) {
      playCombatChipFx(".combat-chip.hp", "is-hit");
      showCombatFloat(".combat-chip.hp", `-${delta.hp}`, "damage");
    }
    if (delta.mana) {
      playCombatChipFx(".combat-chip.mana", "is-mana-flash");
      showCombatFloat(".combat-chip.mana", `-${delta.mana}`, "mana");
    }
    if (delta.energy) {
      playCombatChipFx(".combat-chip.energy", "is-energy-flash");
      showCombatFloat(".combat-chip.energy", `-${delta.energy}`, "energy");
    }
    if (ap && apInput) {
      apInput.value = String(apCurrent - ap);
      apInput.dispatchEvent(new Event("input", { bubbles: true }));
      playCombatChipFx(".combat-chip.ap", "is-mana-flash");
      showCombatFloat(".combat-chip.ap", `-${ap}`, "mana");
    }

  if (Object.keys(payload).length > 0) scheduleCombatAutosave(payload);
}

function showCombatFloat(selector, value, kind) {
  const chip = document.querySelector(selector);
  if (!chip) return;

  const node = document.createElement("div");
  node.className = `combat-float ${kind || "damage"}`;
  node.textContent = value;

  chip.appendChild(node);

  setTimeout(() => {
    node.remove();
  }, 800);
}

function parseIntSafe(v) {
  const n = parseInt(String(v ?? "").trim() || "0", 10);
  return Number.isFinite(n) ? n : 0;
}

function coinsToCp({ gold = 0, silver = 0, copper = 0 }) {
  return gold * 1000 + silver * 10 + copper;
}

function updateMoneyPreview(coins) {
  const node = el("moneyPreview");
  if (!node) return;

  const { gold = 0, silver = 0, copper = 0 } = coins || {};
  const totalCp = coinsToCp({ gold, silver, copper });

  node.innerHTML = `Всего <b>${totalCp.toLocaleString("ru-RU")}</b> меди`;
}

let moneyInputsWired = false;

function wireMoneyInputs() {
  if (moneyInputsWired) return;
  moneyInputsWired = true;

  const g = el("f_gold");
  const s = el("f_silver");
  const c = el("f_copper");
  if (!g || !s || !c) return;

  const onInput = () => {
    const coins = {
      gold: parseIntSafe(g.value),
      silver: parseIntSafe(s.value),
      copper: parseIntSafe(c.value),
    };

    if (state.sheet?.character) {
      state.sheet.character.gold = coins.gold;
      state.sheet.character.silver = coins.silver;
      state.sheet.character.copper = coins.copper;
    }

    updateMoneyPreview(coins);
  };

  g.addEventListener("input", onInput);
  s.addEventListener("input", onInput);
  c.addEventListener("input", onInput);

  onInput();
}

function fillInput(id, value) {
  const node = el(id);
  if (!node) return;
  node.value = value ?? "";
}

function tabSwitch(name, direction = 0) {

  document.querySelectorAll("#tabs .nav-link").forEach((b) => {
    const selected = b.dataset.tab === name;
    b.classList.toggle("active", selected);
    b.setAttribute("aria-pressed", String(selected));
  });

  document.querySelectorAll("section.tab").forEach((section) => {
    section.classList.add("d-none");
    section.classList.remove("tab-anim-next", "tab-anim-prev");
  });

  const activeSection = el(`tab-${name}`);
  if (!activeSection) {
    console.warn(`Не найдена вкладка: tab-${name}`);
    return;
  }

  if (direction > 0) activeSection.classList.add("tab-anim-next");
  else if (direction < 0) activeSection.classList.add("tab-anim-prev");
  activeSection.classList.remove("d-none");
  el("resourceSummary").classList.toggle("d-none", name === "main");
  const tabs = el("tabs");
  const current = tabs.querySelector(".active");
  if (current && tabs.scrollWidth > tabs.clientWidth) {
    tabs.scrollLeft = current.offsetLeft - (tabs.clientWidth - current.offsetWidth) / 2;
  }
  window.scrollTo(0, 0);
  updateFab();
}

function buildStatInputs(containerId, fields) {
  const wrap = el(containerId);
  wrap.innerHTML = "";

  fields.forEach(({ key, label }) => {
    const div = document.createElement("div");

    // ✅ спец-поле: Агрессия / Доброта = два числа
    if (key === "aggression_kindness") {
      div.innerHTML = `
        <label class="form-label">${label}</label>

        <div class="stepper stepper-split" style="grid-template-columns: 1fr 14px 1fr;">
          <input class="form-control" type="number" step="1" inputmode="numeric" data-ak="a" placeholder="агрессия" />
          <span class="step-sep">/</span>
          <input class="form-control" type="number" step="1" inputmode="numeric" data-ak="k" placeholder="доброта" />
        </div>

        <input type="hidden" data-key="${key}" />
      `;

      // обновляем скрытое поле "a/b" при вводе
      const a = div.querySelector('input[data-ak="a"]');
      const k = div.querySelector('input[data-ak="k"]');
      const hidden = div.querySelector(`input[data-key="${key}"]`);

      const sync = () => {
        const av = String(a.value ?? "").trim();
        const kv = String(k.value ?? "").trim();
        hidden.value = `${av}/${kv}`;
      };

      a.addEventListener("input", sync);
      k.addEventListener("input", sync);
      sync();

      wrap.appendChild(div);
      return;
    }

    // остальные статы как раньше
    div.innerHTML = `
      <label class="form-label" for="stat_${key}">${label}</label>
      <div class="stepper stepper-stat">
        <button class="btn btn-outline-light step-btn" type="button" aria-label="${label} −1" data-step="-1">−</button>
        <input id="stat_${key}" class="form-control num stat-num" type="number" step="1" data-key="${key}" />
        <button class="btn btn-outline-light step-btn" type="button" aria-label="${label} +1" data-step="+1">+</button>
      </div>
    `;
    wrap.appendChild(div);
  });
}


function readStatInputs(containerId) {
  const data = {};
  el(containerId).querySelectorAll("input[data-key]").forEach((input) => {
    const key = input.dataset.key;
    const val = String(input.value ?? "").trim();
    if (val !== "") data[key] = val;
  });
  return data;
}

function fillStatInputs(containerId, source) {
  const root = el(containerId);

  // ✅ заполняем спец-поле aggression_kindness
  const hidden = root.querySelector('input[data-key="aggression_kindness"]');
  if (hidden) {
    const raw = String(source?.aggression_kindness ?? "").trim(); // "10/5"
    const [a, k] = raw.split("/");

    const aInp = root.querySelector('input[data-ak="a"]');
    const kInp = root.querySelector('input[data-ak="k"]');

    if (aInp) aInp.value = a ?? "";
    if (kInp) kInp.value = k ?? "";

    hidden.value = raw || `${aInp?.value ?? ""}/${kInp?.value ?? ""}`;
  }

  // остальные инпуты как раньше
  root.querySelectorAll('input[data-key]').forEach((input) => {
    const key = input.dataset.key;
    if (key === "aggression_kindness") return; // уже сделали выше
    input.value = source?.[key] ?? 0;
  });
}

function renderList(containerId, rows, onDelete, opts = {}) {
  const root = el(containerId);
  if (!root) return;
  root.innerHTML = "";
  if (!rows || rows.length === 0) {
    const empty = {
      invList: "В рюкзаке пока нет предметов.",
      spellsList: "Здесь появятся выученные заклинания.",
      abilitiesList: "У персонажа пока нет активных способностей.",
      passiveAbilitiesList: "У персонажа пока нет пассивных умений.",
      statesList: "На персонажа не действуют состояния.",
      summonsList: "У персонажа пока нет призванных существ.",
    };
    root.innerHTML = `<div class="muted">${empty[containerId] || "Ничего не найдено."}</div>`;
    return;
  }

  const icon = opts.icon || "bi-dot";
  rows.forEach((r) => {
    const card = document.createElement("div");
    card.className = "item";

    const title = escapeHtml(r.title || r.name || "");
    const preview = r.preview || "";
    const details = escapeHtml(r.details || r.description || "");
    if (details) {
      card.tabIndex = 0;
      card.setAttribute("aria-expanded", "false");
    }

    card.innerHTML = `
      <div class="item-head">
        <div class="min-w-0">
          <div class="item-title">
            <i class="bi ${icon}"></i>
            <span>${title}</span>
          </div>
          ${preview ? `<div class="item-sub">${preview}</div>` : ``}
        </div>

        <div class="d-flex align-items-center gap-2 item-actions">
          <i class="bi bi-chevron-down item-caret"></i>
        
          ${opts.onFavorite ? `
            <button class="btn btn-sm btn-outline-light ${r.favorite ? "is-favorite" : ""}" data-act="favorite" title="В избранное">
              <i class="bi ${r.favorite ? "bi-star-fill" : "bi-star"}"></i>
            </button>
          ` : ``}
        
          ${opts.onUse ? `
            <button class="btn btn-sm btn-outline-light" data-act="use" title="Использовать">
              <i class="bi bi-play-fill"></i>
            </button>
          ` : ``}
        
          ${opts.onEdit ? `
            <button class="btn btn-sm btn-outline-light" data-act="edit" title="Редактировать">
              <i class="bi bi-pencil"></i>
            </button>
          ` : ``}
        
          <button class="btn btn-sm btn-outline-light" data-act="delete" title="Удалить">
            <i class="bi bi-trash3"></i>
          </button>
        </div>
      </div>

      <div class="item-details d-none">${details}</div>
    `;

    // раскрытие по тапу по карточке (кроме кнопки delete)
    card.addEventListener("click", (e) => {
      const actBtn = e.target.closest("button[data-act]");
      if (actBtn || !details) return;

      const d = card.querySelector(".item-details");
      card.setAttribute("aria-expanded", String(!d.classList.toggle("d-none")));
    });

    const delBtn = card.querySelector("button[data-act='delete']");
    delBtn?.addEventListener("click", async (e) => {
      e.stopPropagation();
      await onDelete(r);
    });

    const useBtn = card.querySelector("button[data-act='use']");
    useBtn?.addEventListener("click", async (e) => {
      e.stopPropagation();
      await opts.onUse(r);
    });

    const favoriteBtn = card.querySelector("button[data-act='favorite']");
      favoriteBtn?.addEventListener("click", async (e) => {
        e.stopPropagation();
        await opts.onFavorite(r);
      });

    const editBtn = card.querySelector("button[data-act='edit']");
    editBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      opts.onEdit(r);
    });

    root.appendChild(card);
  });
}

function escapeHtml(s) {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#039;");
}
function escapeAttr(s) {
  return String(s ?? "").replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;");
}

// ===== Modal helpers
const modalEl = el("editModal");
const modal = new bootstrap.Modal(modalEl);
const restModalEl = el("restModal");
const restModal = restModalEl ? new bootstrap.Modal(restModalEl) : null;
const moveModalEl = el("moveModal");
const moveModal = moveModalEl ? new bootstrap.Modal(moveModalEl) : null;
const armorModalEl = el("armorModal");
const armorModal = armorModalEl ? new bootstrap.Modal(armorModalEl) : null;

// 🔧 FIX: чтобы экран не блокировался после закрытия модалок
restModalEl?.addEventListener("hidden.bs.modal", () => {
  document.querySelectorAll(".modal-backdrop").forEach((node) => node.remove());
  document.body.classList.remove("modal-open");
  document.body.style.removeProperty("padding-right");
});

moveModalEl?.addEventListener("hidden.bs.modal", () => {
  document.querySelectorAll(".modal-backdrop").forEach((node) => node.remove());
  document.body.classList.remove("modal-open");
  document.body.style.removeProperty("padding-right");
});

armorModalEl?.addEventListener("hidden.bs.modal", () => {
  document.querySelectorAll(".modal-backdrop").forEach((node) => node.remove());
  document.body.classList.remove("modal-open");
  document.body.style.removeProperty("padding-right");
});

let modalOnSave = null;

// JSON modal (import/export)
const jsonModalEl = el("jsonModal");
const jsonModal = jsonModalEl ? new bootstrap.Modal(jsonModalEl) : null;
let jsonOnAction = null;

function openJsonModal({ title, label, value, hint, extraHtml, actionText, onAction }) {
  if (!jsonModal) return;
  el("jsonModalTitle").textContent = title;
  el("jsonModalLabel").textContent = label || "Данные";
  el("jsonTextarea").value = value ?? "";
  el("jsonHint").textContent = hint ?? "";
  el("jsonExtra").innerHTML = extraHtml ?? "";
  el("jsonActionBtn").textContent = actionText || "Ок";
  jsonOnAction = onAction;
  jsonModal.show();
}

el("jsonActionBtn")?.addEventListener("click", async () => {
  if (!jsonOnAction) return;
  try {
    await jsonOnAction();
    jsonModal.hide();
  } catch (e) {
    alert(e.message);
  }
});

function getXpPerLevel() {
  // если ты уже добавляла f_xp_per_level — используем его
  const per = intOrNull(el("f_xp_per_level")?.value);
  return (per && per > 0) ? per : 0;
}

function updateXpToNextUI() {
  const per = getXpPerLevel();
  const xp = intOrNull(el("f_xp")?.value) ?? 0;

  const out = el("f_xp_to_next");
  if (!out) return;

  if (!per) {
    out.value = "";
    out.placeholder = "задай XP на уровень";
    return;
  }

  const left = Math.max(0, per - xp);
  out.value = String(left);
}

// применить +lvl N раз (с авто-прибавками)
function applyLevelUps(delta) {
  if (delta <= 0) return;

  const hpPL = intOrNull(el("f_hp_per_level")?.value) ?? 0;
  const manaPL = intOrNull(el("f_mana_per_level")?.value) ?? 0;
  const energyPL = intOrNull(el("f_energy_per_level")?.value) ?? 0;

  const hpMax = intOrNull(el("f_hp_max")?.value) ?? 0;
  const manaMax = intOrNull(el("f_mana_max")?.value) ?? 0;
  const energyMax = intOrNull(el("f_energy_max")?.value) ?? 0;

  const hp = intOrNull(el("f_hp")?.value) ?? 0;
  const mana = intOrNull(el("f_mana")?.value) ?? 0;
  const energy = intOrNull(el("f_energy")?.value) ?? 0;

  const addHp = hpPL * delta;
  const addMana = manaPL * delta;
  const addEnergy = energyPL * delta;

  el("f_hp_max").value = String(hpMax + addHp);
  el("f_mana_max").value = String(manaMax + addMana);
  el("f_energy_max").value = String(energyMax + addEnergy);

  el("f_hp").value = String(hp + addHp);
  el("f_mana").value = String(mana + addMana);
  el("f_energy").value = String(energy + addEnergy);
}

async function addXpAndHandleLevelUp() {
  const per = getXpPerLevel();
  if (!per) {
    alert("Сначала задай XP на уровень");
    return;
  }

  const add = intOrNull(el("f_xp_add")?.value) ?? 0;
  if (add <= 0) return;

  let level = intOrNull(el("f_level")?.value) ?? 1;
  let xp = intOrNull(el("f_xp")?.value) ?? 0;

  xp += add;
  el("f_xp_add").value = "";

  let levelUps = 0;

  while (xp >= per) {
    xp -= per;
    level += 1;
    levelUps += 1;
  }

  el("f_xp").value = String(xp);
  el("f_level").value = String(level);

  if (levelUps > 0) {
    applyLevelUps(levelUps);
  }

  updateXpToNextUI();
  updateCombatHudFromSheet();
  await saveMain();
}

// Templates modal
const templatesModalEl = el("templatesModal");
const templatesModal = templatesModalEl ? new bootstrap.Modal(templatesModalEl) : null;

// Campaigns modal
const campaignsModalEl = el("campaignsModal");
const campaignsModal = campaignsModalEl ? new bootstrap.Modal(campaignsModalEl) : null;

function openModal(title, bodyHtml, onSave) {
  el("modalTitle").textContent = title;
  el("modalBody").innerHTML = bodyHtml;
  modalOnSave = onSave;
  modal.show();
}

el("modalSave").addEventListener("click", async () => {
  if (!modalOnSave) return;
  try {
    await modalOnSave();
    modal.hide();
  } catch (e) {
    alert(e.message);
  }
});

// ===== UI wiring

document.querySelectorAll("#tabs .nav-link").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    if (!tab) return;
    tabSwitch(tab);
  });
});

el("btnSync").addEventListener("click", async () => {
  try {
    await saveEquipment();   // ✅ сначала сохраняем экипировку
    await loadSheet(true);   // ✅ потом синхронизируем
  } catch (e) {
    alert(e.message);
  }
});

el("btnExport")?.addEventListener("click", async () => {
  const id = currentChId();
  if (!id) return;
  const data = await api(`/characters/${id}/export`);
  const json = JSON.stringify(data, null, 2);
  openJsonModal({
    title: "Экспорт персонажа",
    label: "JSON (можно скопировать / сохранить)",
    value: json,
    hint: "Совет: храни в заметках или кидай другу — потом можно импортировать.",
    extraHtml: `
      <div class="d-flex gap-2">
        <button id="btnDownloadJson" class="btn btn-sm btn-outline-light">Скачать .json</button>
      </div>
    `,
    actionText: "Закрыть",
    onAction: async () => {},
  });

  // скачивание
  setTimeout(() => {
    const b = document.getElementById("btnDownloadJson");
    if (!b) return;
    b.addEventListener("click", () => {
      const blob = new Blob([json], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(state.sheet?.character?.name || "character").replaceAll(" ", "_")}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }, 0);
});

el("btnImport")?.addEventListener("click", async () => {
  openJsonModal({
    title: "Импорт персонажа",
    label: "Вставь JSON",
    value: "",
    hint: "Вставь JSON из Экспорта и нажми ‘Импортировать’.",
    extraHtml: `
      <label class="form-label mt-2">Новое имя (необязательно)</label>
      <input id="importNewName" class="form-control" placeholder="Оставь пустым чтобы взять имя из JSON" />
    `,
    actionText: "Импортировать",
    onAction: async () => {
      const raw = el("jsonTextarea").value.trim();
      if (!raw) throw new Error("Вставь JSON");
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("JSON не распарсился — проверь скобки/кавычки");
      }
      const newName = document.getElementById("importNewName")?.value?.trim();
      if (newName) parsed.new_name = newName;
      await api(`/characters/import`, { method: "POST", body: JSON.stringify(parsed) });
      await loadCharacters();
      await loadSheet();
      setStatus("Импортировано ✅");
    },
  });
});

el("btnTemplates")?.addEventListener("click", () => {
  if (!templatesModal) return;
  renderTemplatesModal();
  templatesModal.show();
});

el("btnCampaigns")?.addEventListener("click", async () => {
  if (!campaignsModal) return;
  await loadCampaigns();
  renderCampaignsModal();
  campaignsModal.show();
});

el("btnCreateCampaign")?.addEventListener("click", async () => {
  const name = el("campName").value.trim();
  if (!name) return alert("Название кампании обязательно");
  await api(`/campaigns`, { method: "POST", body: JSON.stringify({ name }) });
  el("campName").value = "";
  await loadCampaigns();
  await renderCampaignsModal();
});

el("btnJoinCampaign")?.addEventListener("click", async () => {
  const code = el("campJoinCode").value.trim();
  if (!code) return alert("Введи код приглашения");
  try {
    await api(`/campaigns/join`, { method: "POST", body: JSON.stringify({ invite_code: code }) });
  } catch (e) {
    return alert("Не удалось присоединиться — проверь код приглашения");
  }
  el("campJoinCode").value = "";
  await loadCampaigns();
  await renderCampaignsModal();
});

const messagesModalEl = el("messagesModal");
const messagesModal = messagesModalEl ? new bootstrap.Modal(messagesModalEl) : null;

el("btnMessages")?.addEventListener("click", async () => {
  if (!messagesModal) return;
  await loadCampaigns();
  messagesModal.show();
  await renderMessagesModal();
});

el("msgCampaignSelect")?.addEventListener("change", () => {
  populateMessageTargets(el("msgCampaignSelect").value);
});

el("btnSendMessage")?.addEventListener("click", async () => {
  const campaignId = el("msgCampaignSelect").value;
  const targetRaw = el("msgTargetSelect").value;
  const text = el("msgText").value.trim();
  if (!campaignId) return alert("Нет кампании для отправки");
  if (!text) return alert("Введи текст сообщения");

  await api(`/campaigns/${campaignId}/messages`, {
    method: "POST",
    body: JSON.stringify({ text, target_user_id: targetRaw ? Number(targetRaw) : null }),
  });
  el("msgText").value = "";
  await renderMessagesModal();
});

// ===== История действий (персистентный лог на сервере)

const historyModalEl = el("historyModal");
const historyModal = historyModalEl ? new bootstrap.Modal(historyModalEl) : null;

el("btnHistory")?.addEventListener("click", async () => {
  if (!historyModal) return;
  historyModal.show();
  await renderHistoryModal();
});

async function renderHistoryModal() {
  const root = el("historyLogList");
  const id = currentChId();
  if (!root) return;
  if (!id) {
    root.innerHTML = `<div class="combat-log-empty">Нет выбранного персонажа.</div>`;
    return;
  }

  root.innerHTML = `<div class="combat-log-empty">Загрузка…</div>`;

  try {
    const entries = await api(`/characters/${id}/log`);
    if (!entries.length) {
      root.innerHTML = `<div class="combat-log-empty">История пуста.</div>`;
      return;
    }

    root.innerHTML = entries
      .map((e) => {
        const type = getCombatLogType(e.text);
        const time = new Date(e.created_at).toLocaleString("ru-RU", {
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        });
        return `<div class="combat-log-item ${type}"><span class="combat-log-time">${escapeHtml(time)}</span> ${escapeHtml(e.text)}</div>`;
      })
      .join("");
  } catch (e) {
    console.error("Failed to load action log:", e);
    root.innerHTML = `<div class="combat-log-empty">Не удалось загрузить историю.</div>`;
  }
}

el("btnClearHistoryLog")?.addEventListener("click", async () => {
  const id = currentChId();
  if (!id) return;
  if (!confirm("Удалить всю историю действий этого персонажа? Отменить нельзя.")) return;

  await api(`/characters/${id}/log`, { method: "DELETE" });
  await renderHistoryModal();
});

// ===== Подписка (доступ по коду, выдаётся вручную)

const subscriptionModalEl = el("subscriptionModal");
const subscriptionModal = subscriptionModalEl ? new bootstrap.Modal(subscriptionModalEl) : null;

el("btnSubscription")?.addEventListener("click", () => {
  if (!subscriptionModal) return;
  renderSubscriptionModal();
  subscriptionModal.show();
});

function renderSubscriptionModal() {
  const me = state.me;
  const statusEl = el("subStatus");
  if (statusEl) {
    if (me?.subscription_active) {
      const until = new Date(me.subscription_expires_at).toLocaleDateString("ru-RU");
      statusEl.textContent = `✅ Подписка активна до ${until}`;
    } else {
      statusEl.textContent = "Подписки нет — совместный бой (для ДМ) и конструктор кастомных полей недоступны.";
    }
  }

  const isDev = !!me?.is_dev;
  el("subDevSection")?.classList.toggle("d-none", !isDev);
  if (isDev) renderAccessCodesList();
}

async function renderAccessCodesList() {
  const root = el("subCodesList");
  if (!root) return;

  root.innerHTML = `<div class="muted">Загрузка…</div>`;
  let codes;
  try {
    codes = await api("/dev/access-codes");
  } catch (e) {
    root.innerHTML = `<div class="muted">Не удалось загрузить список.</div>`;
    return;
  }

  if (!codes.length) {
    root.innerHTML = `<div class="muted">Кодов пока не выдавали.</div>`;
    return;
  }

  root.innerHTML = codes
    .map((c) => {
      const created = new Date(c.created_at).toLocaleDateString("ru-RU");
      const status = c.redeemed_by_name
        ? `Погашен: ${escapeHtml(c.redeemed_by_name)} · ${new Date(c.redeemed_at).toLocaleDateString("ru-RU")}`
        : "Свободен";
      return `
        <div class="item">
          <div class="item-title">${escapeHtml(c.code)}</div>
          <div class="item-sub">${c.duration_days} дн. · выдан ${created} · ${status}</div>
        </div>
      `;
    })
    .join("");
}

el("btnRedeemCode")?.addEventListener("click", async () => {
  const input = el("subCodeInput");
  const code = (input?.value || "").trim();
  if (!code) return alert("Введи код");

  try {
    await api("/subscription/redeem", { method: "POST", body: JSON.stringify({ code }) });
  } catch (e) {
    return alert("Не удалось активировать код: " + e.message);
  }

  input.value = "";
  await loadMe();
  renderSubscriptionModal();
  setStatus("Подписка активирована ✅");
});

el("btnGenerateCode")?.addEventListener("click", async () => {
  const days = Number(el("subGenDays")?.value || 30);
  const entry = await api("/dev/access-codes", { method: "POST", body: JSON.stringify({ duration_days: days }) });

  const resultEl = el("subGenResult");
  if (resultEl) {
    resultEl.innerHTML = `<div class="item-title">Код: <span style="user-select:all">${escapeHtml(entry.code)}</span></div><div class="item-sub">на ${entry.duration_days} дн.</div>`;
  }

  await renderAccessCodesList();
});

// ===== Feedback (bugs/suggestions)

const feedbackModalEl = el("feedbackModal");
const feedbackModal = feedbackModalEl ? new bootstrap.Modal(feedbackModalEl) : null;
let feedbackKind = "bug";

el("btnFeedback")?.addEventListener("click", () => {
  if (!feedbackModal) return;
  feedbackModal.show();
});

el("fbKindBug")?.addEventListener("click", () => {
  feedbackKind = "bug";
  el("fbKindBug").classList.add("active");
  el("fbKindSuggestion").classList.remove("active");
});

el("fbKindSuggestion")?.addEventListener("click", () => {
  feedbackKind = "suggestion";
  el("fbKindSuggestion").classList.add("active");
  el("fbKindBug").classList.remove("active");
});

el("btnSendFeedback")?.addEventListener("click", async () => {
  const text = el("fbText").value.trim();
  if (!text) return alert("Введи текст");
  const res = await api("/feedback", { method: "POST", body: JSON.stringify({ kind: feedbackKind, text }) });
  el("fbText").value = "";
  feedbackModal?.hide();
  setStatus("Спасибо, отправлено ✅");

  // сразу видно, почему уведомление в Telegram не пришло, без необходимости
  // лезть в серверные логи — не гейтим на is_dev, т.к. если проблема именно в
  // том, что DEV_USER_IDS не настроен, то is_dev тоже будет false
  const results = res?.notify_results || [];
  if (results.length === 0) {
    alert("Диагностика: DEV_USER_IDS не настроен на сервере — уведомление никому не отправлялось.");
  } else {
    const failed = results.filter((r) => !r.ok);
    if (failed.length > 0) {
      alert(
        "Диагностика: не удалось отправить уведомление в Telegram:\n" +
        failed.map((r) => `tg_id ${r.tg_id}: ${r.error}`).join("\n")
      );
    }
  }
});

// ===== Dev panel

const devModalEl = el("devModal");
const devModal = devModalEl ? new bootstrap.Modal(devModalEl) : null;

el("btnDevPanel")?.addEventListener("click", async () => {
  if (!devModal) return;
  devModal.show();
  const [info, stats] = await Promise.all([api("/dev/info"), api("/dev/stats")]);
  el("devInfo").innerHTML = `Время сервера: ${escapeHtml(info.server_time)}<br>Ревизия БД: ${escapeHtml(info.alembic_revision || "—")}`;
  el("devStats").innerHTML = Object.entries(stats)
    .map(([k, v]) => `${escapeHtml(k)}: <b>${v}</b>`)
    .join("<br>");
});

el("btnDevLoginAs")?.addEventListener("click", async () => {
  const tgId = Number(el("devTgId").value);
  if (!tgId) return alert("Введи tg_id");
  const firstName = el("devFirstName").value.trim() || null;
  await api("/dev/login-as", { method: "POST", body: JSON.stringify({ tg_id: tgId, first_name: firstName }) });
  location.reload();
});

el("f_campaign")?.addEventListener("change", async () => {
  const id = currentChId();
  if (!id) return;
  const raw = el("f_campaign").value;
  await api(`/characters/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ campaign_id: raw ? Number(raw) : null }),
  });
  if (id !== currentChId() || state.sheet?.character?.id !== id) return;
  state.sheet.character.campaign_id = raw ? Number(raw) : null;
  updateGroupBattleTabVisibility();
  setStatus("Кампания обновлена ✅");
  await loadCharacters();
});

function updateThemeToggleIcon() {
  const icon = document.querySelector("#btnThemeToggle i");
  if (!icon) return;
  const isLight = window.dndTheme?.get() === "light";
  icon.className = isLight ? "bi bi-moon-stars" : "bi bi-sun";
  el("btnThemeToggle").title = isLight ? "Включить тёмную тему" : "Включить светлую тему";
}

updateThemeToggleIcon();

el("btnThemeToggle")?.addEventListener("click", () => {
  window.dndTheme?.toggle();
  updateThemeToggleIcon();
});

if (!tgInitData()) {
  el("btnLogout")?.classList.remove("d-none");
}

async function doLogout() {
  try {
    await fetch(`${API_BASE}/api/auth/logout`, { method: "POST", credentials: "include" });
  } finally {
    location.href = "login.html";
  }
}

el("btnLogout")?.addEventListener("click", doLogout);
el("createFirst").addEventListener("click", () => el("btnNew").click());
el("editHero").addEventListener("click", () => {
  document.querySelector(".profile-panel").scrollIntoView({ block: "start" });
  el("f_name").focus({ preventScroll: true });
});
document.querySelectorAll("[data-shortcut]").forEach(button => {
  button.addEventListener("click", () => el(button.dataset.shortcut).click());
});
document.addEventListener("keydown", event => {
  if ((event.key === "Enter" || event.key === " ") &&
      event.target.matches(".item[tabindex], .equip-card, .armor-clickable")) {
    event.preventDefault();
    event.target.click();
  }
});

// Keep the existing manual save close by while editing the character sheet.
el("tab-main").addEventListener("input", event => {
  if (event.target.id.startsWith("f_") &&
      !["f_xp_add", "f_campaign", "f_ap_current", "f_level_up_rules"].includes(event.target.id)) {
    document.querySelector(".save-row").classList.add("is-dirty");
  }
});

el("characterSelect").addEventListener("change", async (e) => {
  state.chId = Number(e.target.value);
  updateDeleteCharacterButtonState();
  await loadSheet();
});

function updateDeleteCharacterButtonState() {
  const btn = el("btnDeleteCharacter");
  if (!btn) return;
  const ch = (state.characters || []).find((c) => c.id === currentChId());
  btn.disabled = !ch || !ch.is_own;
}

el("btnDeleteCharacter")?.addEventListener("click", async () => {
  const chId = currentChId();
  const ch = (state.characters || []).find((c) => c.id === chId);
  if (!ch || !ch.is_own) return;

  const typed = prompt(
    `Это безвозвратно удалит персонажа «${ch.name}» вместе с инвентарём, заклинаниями, способностями и состояниями.\n\nЧтобы подтвердить, введи имя персонажа:`
  );
  if (typed === null) return;
  if (typed.trim() !== ch.name) {
    alert("Имя не совпадает — персонаж не удалён.");
    return;
  }

  await api(`/characters/${chId}`, { method: "DELETE" });
  state.chId = null;
  await loadCharacters();
  updateDeleteCharacterButtonState();
  await loadSheet();
});

el("btnNew").addEventListener("click", () => {
  const options = [
    `<option value="">Без шаблона</option>`,
    ...state.templates.map((t) => `<option value="${t.id}">${escapeHtml(t.name)}</option>`),
  ].join("");
  openModal(
    "Новый персонаж",
    `
      <label class="form-label">Имя</label>
      <input id="newName" class="form-control" placeholder="Напр. Элвин" />
      <div class="mt-2">
        <label class="form-label">Создать по шаблону</label>
        <select id="newTpl" class="form-select">${options}</select>
      </div>
    `,
    async () => {
      const name = document.getElementById("newName").value.trim();
      if (!name) throw new Error("Введите имя");
      const tplId = document.getElementById("newTpl").value;
      const path = tplId ? `/templates/${tplId}/create-character` : "/characters";
      const result = await api(path, { method: "POST", body: JSON.stringify({ name }) });
      state.chId = result.character_id ?? result.id;
      if (tplId) setActiveTemplateId(Number(tplId));
      await loadCharacters();
      await loadSheet();
      tabSwitch(activeTabs()[0]);
    }
  );
});

// MAIN save
async function saveMain(extra = {}) {
  // автоконвертация монет перед сохранением
  // монеты: сохраняем как ввели (без автоконвертации)
    const coinsRaw = {
      gold: parseIntSafe(el("f_gold")?.value),
      silver: parseIntSafe(el("f_silver")?.value),
      copper: parseIntSafe(el("f_copper")?.value),
    };

    // превью оставляем конвертированным (только для отображения)
  const payload = {
    name: el("f_name").value.trim(),
    race: el("f_race").value.trim(),
    klass: el("f_klass").value.trim(),
    gender: el("f_gender").value.trim(),
    level: intOrNull(el("f_level").value),
    xp: intOrNull(el("f_xp").value),
    xp_per_level: intOrNull(el("f_xp_per_level")?.value),

    gold: coinsRaw.gold,
    silver: coinsRaw.silver,
    copper: coinsRaw.copper,

    hp: intOrNull(el("f_hp").value),
    hp_max: intOrNull(el("f_hp_max").value),
    hp_per_level: intOrNull(el("f_hp_per_level").value),

    mana: intOrNull(el("f_mana").value),
    mana_max: intOrNull(el("f_mana_max").value),
    mana_per_level: intOrNull(el("f_mana_per_level").value),

    energy: intOrNull(el("f_energy").value),
    energy_max: intOrNull(el("f_energy_max").value),
    energy_per_level: intOrNull(el("f_energy_per_level").value),

    attack: intOrNull(el("f_attack_live")?.value),

    level_up_rules: el("f_level_up_rules").value,

    ...extra,
  };

  // remove nulls
  Object.keys(payload).forEach((k) => payload[k] === null && delete payload[k]);

  const id = currentChId();
  if (!id) return;
  await api(`/characters/${id}`, { method: "PATCH", body: JSON.stringify(payload) });
  if (currentChId() !== id) return;
  await loadSheet(false);
  setStatus("Сохранено ✅");
}

let combatAutosaveTimer = null;

function scheduleCombatAutosave(extra = {}) {
  clearTimeout(combatAutosaveTimer);

  const characterId = currentChId();
  combatAutosaveTimer = setTimeout(async () => {
    if (!characterId || currentChId() !== characterId) return;
    try {
      await saveMain(extra);
    } catch (e) {
      console.error("Combat autosave failed:", e);
      setStatus("Ошибка автосохранения");
    }
  }, 350);
}

document.getElementById("btnSaveMain").addEventListener("click", () => saveMain());
document.getElementById("btnSaveRules").addEventListener("click", () => saveMain());

// STATS
const personalityFields = [
  { key: "aggression", label: "Агрессия" },
  { key: "kindness", label: "Доброта" },
  { key: "intellect", label: "Интеллект" },
  { key: "fearlessness", label: "Бесстрашие" },
  { key: "confidence", label: "Уверенность" },
  { key: "humor", label: "Точность" },
  { key: "emotionality", label: "Эмоциональность" },
  { key: "sociability", label: "Общительность" },
  { key: "responsibility", label: "Ответственность" },
  { key: "intimidation", label: "Запугивание" },
  { key: "attentiveness", label: "Внимательность" },
  { key: "learnability", label: "Обучаемость" },
  { key: "luck", label: "Удача" },
  { key: "stealth", label: "Скрытность" },
];

const combatFields = [
  { key: "initiative", label: "Инициатива" },
  { key: "attack", label: "Атака" },
  { key: "counterattack", label: "Контратака" },
  { key: "steps", label: "Шаги" },
  { key: "defense", label: "Защита" },
  { key: "perm_armor", label: "Броня (пост.)" },
  { key: "temp_armor", label: "Броня (врем.)" },
  { key: "action_points", label: "Очки действий" },
  { key: "dodges", label: "Увороты" },
];

buildStatInputs("statsPersonality", personalityFields);
buildStatInputs("statsCombat", combatFields);

el("btnSaveEquip")?.addEventListener("click", async () => {
  try {
    await saveEquipment();
    await loadSheet(false);
  } catch (e) {
    alert(e.message);
  }
});


el("btnSaveStats").addEventListener("click", async () => {
  const extra = { ...readStatInputs("statsPersonality"), ...readStatInputs("statsCombat") };
  await saveMain(extra);
});

// EQUIPMENT
const equipFields = [
  { key: "head", label: "Голова" },
  { key: "armor", label: "Броня" },
  { key: "back", label: "Спина" },
  { key: "hands", label: "Руки" },
  { key: "legs", label: "Ноги" },
  { key: "feet", label: "Ступни" },
  { key: "weapon1", label: "Оружие 1" },
  { key: "weapon2", label: "Оружие 2" },
  { key: "belt", label: "Пояс" },
  { key: "ring1", label: "Кольцо 1" },
  { key: "ring2", label: "Кольцо 2" },
  { key: "ring3", label: "Кольцо 3" },
  { key: "ring4", label: "Кольцо 4" },
  { key: "jewelry", label: "Украшения" },
];

state.equipDraft = {};

function parseEquipSlot(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return { name: "", ac_bonus: 0, stats: "", info: "" };
  if (s.startsWith("{") && s.endsWith("}")) {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === "object") {
        return {
          name: String(o.name ?? ""),
          ac_bonus: Number(o.ac_bonus ?? 0) || 0,
          stats: String(o.stats ?? ""),
          info: String(o.info ?? ""),
        };
      }
    } catch {}
  }
  return { name: s, ac_bonus: 0, stats: "", info: "" };
}

function serializeEquipSlot(slot) {
  const name = String(slot?.name ?? "").trim();
  const ac = Number(slot?.ac_bonus ?? 0) || 0;
  const stats = String(slot?.stats ?? "").trim();
  const info = String(slot?.info ?? "").trim();

  // если только имя — храним как раньше (простая строка)
  if (name && !ac && !stats && !info) return name;
  // если всё пусто — пустая строка
  if (!name && !ac && !stats && !info) return "";
  // иначе — JSON
  return JSON.stringify({ name, ac_bonus: ac, stats, info });
}

function equipArmorBonusTotal() {
  let sum = 0;
  equipFields.forEach(({ key }) => {
    const slot = parseEquipSlot(state.equipDraft?.[key]);
    sum += Number(slot.ac_bonus || 0);
  });
  return sum;
}

function renderEquipUI() {
  const wrap = el("equipGrid");
  if (!wrap) return;
  wrap.innerHTML = "";

  const bonus = equipArmorBonusTotal();
  const bonusEl = el("equipBonus");
  if (bonusEl) {
    bonusEl.innerHTML = `Бонус брони от экипировки: <b>${bonus ? `+${bonus}` : `0`}</b>`;
  }

  equipFields.forEach(({ key, label }) => {
    const raw = state.equipDraft?.[key] ?? "";
    const slot = parseEquipSlot(raw);

    const name = slot.name?.trim() || "—";
    const ac = Number(slot.ac_bonus || 0);
    const stats = slot.stats?.trim() || "";
    const info = slot.info?.trim() || "";

    const card = document.createElement("div");
    card.className = "equip-card";
    card.tabIndex = 0;
    card.setAttribute("role", "button");

    card.innerHTML = `
      <div class="equip-top">
        <div class="equip-slot">
          <i class="bi ${equipIcons[key] || "bi-shield"}"></i>
          <span class="equip-label">${label}:</span>
          <span
            class="equip-name ${name === "—" ? "equip-empty" : ""}"
            title="${name !== "—" ? escapeAttr(name) : ""}"
          >
            ${escapeHtml(name)}
          </span>
        </div>
    
        ${ac ? `<span class="equip-ac-badge">+${ac} AC</span>` : ``}
      </div>
    
      ${stats ? `<div class="equip-sub">${escapeHtml(stats)}</div>` : ""}
      ${info ? `<div class="equip-info">${escapeHtml(info)}</div>` : ""}
    `;

    card.addEventListener("click", () => {
      openEquipSlotModal(key, label);
    });

    wrap.appendChild(card);
  });
}

async function saveEquipment() {
  const id = currentChId();
  if (!id) return;

  // отправляем весь черновик на сервер
  const payload = {};
  equipFields.forEach(({ key }) => {
    payload[key] = state.equipDraft?.[key] ?? "";
  });

  await api(`/characters/${id}/equipment`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });

  setStatus("Экипировка сохранена ✅");
}


const equipIcons = {
  head: "bi-person-badge",        // Голова
  armor: "bi-shield-fill",        // Броня
  back: "bi-backpack",            // Спина
  hands: "bi-hand-index-thumb",   // Руки
  legs: "bi-person-walking",      // Ноги
  feet: "bi-arrow-down-circle",   // Ступни (условно, но читаемо)

  weapon1: "bi-crosshair",            // Оружие 1
  weapon2: "bi-crosshair",            // Оружие 2
  belt: "bi-bag",                 // Пояс

  ring1: "bi-gem",
  ring2: "bi-gem",
  ring3: "bi-gem",
  ring4: "bi-gem",

  jewelry: "bi-stars"             // Украшения
};

function openEquipSlotModal(key, label) {
  const cur = parseEquipSlot(state.equipDraft?.[key]);

  openModal(
    `Экипировка: ${label}`,
    `
      <label class="form-label">Название</label>
      <input id="m_eq_name" class="form-control" />

      <div class="row g-2 mt-2">
        <div class="col-4">
          <label class="form-label">AC бонус</label>
          <input id="m_eq_ac" type="number" class="form-control" value="0" />
        </div>
      </div>

      <label class="form-label mt-2">Характеристика</label>
      <input id="m_eq_stats" class="form-control" placeholder="Напр. +2 ловк, сопротивление огню" />

      <label class="form-label mt-2">Доп. Информация</label>
      <textarea id="m_eq_info" class="form-control" rows="3" placeholder="Любые заметки"></textarea>
    `,
    async () => {
      const name = document.getElementById("m_eq_name").value;
      const ac_bonus = intOrNull(document.getElementById("m_eq_ac").value) ?? 0;
      const stats = document.getElementById("m_eq_stats").value;
      const info = document.getElementById("m_eq_info").value;
      const nameTrim = String(name || "").trim();
      const allEmpty = !nameTrim && !ac_bonus && !String(stats||"").trim() && !String(info||"").trim();

      state.equipDraft[key] = allEmpty ? "" : serializeEquipSlot({ name, ac_bonus, stats, info });
      renderEquipUI();
    }
  );

  document.getElementById("m_eq_name").value = cur.name || "";
  document.getElementById("m_eq_ac").value = String(cur.ac_bonus ?? 0);
  document.getElementById("m_eq_stats").value = cur.stats || "";
  document.getElementById("m_eq_info").value = cur.info || "";
}

// CUSTOM FIELDS (from template)
function renderCustomFields() {
  const root = el("customRoot");
  if (!root) return;
  root.innerHTML = "";

  const config = state.sheet?.template?.config || {};
  const sections = Array.isArray(config.custom_sections) ? config.custom_sections : [];
  const values = state.sheet?.custom_values || {};

  if (!sections.length) {
    root.innerHTML = `<div class="muted">В этом шаблоне нет кастомных полей. Создай/выбери шаблон и добавь custom_sections.</div>`;
    return;
  }

  sections.forEach((sec) => {
    const title = sec.title || sec.name || "Раздел";
    const card = document.createElement("div");
    card.className = "card card-soft mb-3";
    const fields = Array.isArray(sec.fields) ? sec.fields : [];
    card.innerHTML = `
      <div class="card-body">
        <div class="section-title">${escapeHtml(title)}</div>
        <div class="grid-2" data-custom-grid></div>
      </div>
    `;

    const grid = card.querySelector("[data-custom-grid]");
    fields.forEach((f) => {
      const key = String(f.key || "").trim();
      if (!key) return;
      const label = f.label || key;
      const type = (f.type || "text").toLowerCase();
      const val = values[key] ?? f.default ?? (type === "number" ? 0 : "");

      const wrap = document.createElement("div");
      if (type === "textarea") {
        wrap.innerHTML = `
          <label class="form-label">${escapeHtml(label)}</label>
          <textarea class="form-control" rows="3" data-ckey="${escapeHtml(key)}" data-ctype="textarea">${escapeHtml(val)}</textarea>
        `;
      } else if (type === "number") {
        wrap.innerHTML = `
          <label class="form-label">${escapeHtml(label)}</label>
          <input class="form-control" type="number" data-ckey="${escapeHtml(key)}" data-ctype="number" value="${escapeHtml(val)}" />
        `;
      } else if (type === "checkbox") {
        const checked = Boolean(val) ? "checked" : "";
        wrap.innerHTML = `
          <div class="form-check mt-2">
            <input class="form-check-input" type="checkbox" data-ckey="${escapeHtml(key)}" data-ctype="checkbox" id="ck_${escapeHtml(key)}" ${checked}>
            <label class="form-check-label" for="ck_${escapeHtml(key)}">${escapeHtml(label)}</label>
          </div>
        `;
      } else {
        wrap.innerHTML = `
          <label class="form-label">${escapeHtml(label)}</label>
          <input class="form-control" data-ckey="${escapeHtml(key)}" data-ctype="text" value="${escapeHtml(val)}" />
        `;
      }
      grid.appendChild(wrap);
    });

    root.appendChild(card);
  });
}

function getActiveTabKey() {
  const btn = document.querySelector("#tabs .nav-link.active");
  return btn ? btn.dataset.tab : "main";
}

function updateFab() {
  const fab = el("fabAdd");
  if (!fab) return;

  const tab = getActiveTabKey();
  const allowed = new Set(activeTabs());

  const tabsWithFab = ["inv", "spells", "abilities", "passive-abilities", "states", "summons"];
  const shouldShow = allowed.has(tab) && tabsWithFab.includes(tab);

  fab.classList.toggle("d-none", !shouldShow);
  showFabMenu(false);
}

function showFabMenu(show) {
  const m = document.getElementById("fabMenu");
  if (!m) return;
  m.classList.toggle("d-none", !show);
}

function wireFabMenu() {
  const fab = document.getElementById("fabAdd");
  const menu = document.getElementById("fabMenu");
  if (!fab || !menu) return;

  // клики по пунктам меню
  menu.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;

    const action = btn.dataset.action;
    showFabMenu(false);

    // вызываем то, что у тебя точно есть:
    if (action === "add-spell") return openSpellModal("spell");
    if (action === "add-ability") return openSpellModal("ability");
    if (action === "add-summon") return openSummonModal();

    // а вот это попробуем дернуть через существующие кнопки (если есть)
    if (action === "add-item") return document.getElementById("btnAddItem")?.click();
    if (action === "add-state") return document.getElementById("btnAddState")?.click();
  });

  // обычной тап по FAB: действие по вкладке (как у тебя уже было)
  // долгий тап/ПК-правый клик: открыть меню

  let pressTimer = null;

  const startPress = () => {
    pressTimer = window.setTimeout(() => {
      showFabMenu(true);
    }, 420);
  };

  const cancelPress = () => {
    if (pressTimer) window.clearTimeout(pressTimer);
    pressTimer = null;
  };

  // touch
  fab.addEventListener("touchstart", (e) => {
    startPress();
  }, { passive: true });

  fab.addEventListener("touchend", (e) => {
    cancelPress();
  });

  // mouse
  fab.addEventListener("mousedown", (e) => {
    if (e.button === 2) return; // right click handled below
    startPress();
  });
  fab.addEventListener("mouseup", (e) => cancelPress());
  fab.addEventListener("mouseleave", (e) => cancelPress());

  // правый клик как альтернатива long-press на ПК
  fab.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    showFabMenu(true);
  });

  // клик по FAB
  fab.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();

    // если меню уже открыто — закрыть
    if (!menu.classList.contains("d-none")) {
      showFabMenu(false);
      return;
    }

    // обычный клик = открыть меню
    showFabMenu(true);
  });
  // клик вне меню закрывает его
  document.addEventListener("click", (e) => {
    if (menu.classList.contains("d-none")) return;
    const inMenu = e.target.closest("#fabMenu");
    const inFab = e.target.closest("#fabAdd");
    if (!inMenu && !inFab) showFabMenu(false);
  });

  // ESC закрывает меню
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") showFabMenu(false);
  });
}

function readCustomFields() {
  const root = el("customRoot");
  const values = {};
  if (!root) return values;
  root.querySelectorAll("[data-ckey]").forEach((node) => {
    const key = node.getAttribute("data-ckey");
    const type = node.getAttribute("data-ctype");
    if (!key) return;
    if (type === "checkbox") {
      values[key] = Boolean(node.checked);
    } else if (type === "number") {
      const n = intOrNull(node.value);
      values[key] = n === null ? 0 : n;
    } else {
      values[key] = node.value ?? "";
    }
  });
  return values;
}

el("btnSaveCustom")?.addEventListener("click", async () => {
  const id = currentChId();
  if (!id) return;
  await api(`/characters/${id}/custom`, { method: "PATCH", body: JSON.stringify({ values: readCustomFields() }) });
  await loadSheet(false);
  setStatus("Сохранено ✅");
  updateFab();
});

// INVENTORY / SPELLS / ABILITIES / STATES
function openItemModal(existing = null) {
  const isEdit = !!existing;
  const title = isEdit ? "Редактировать предмет" : "Добавить предмет";

  openModal(
    title,
    `
      <label class="form-label">Название</label>
      <input id="m_name" class="form-control" />

      <div class="row g-2 mt-2">
        <div class="col-6">
          <label class="form-label">Количество</label>
          <input id="m_qty" type="number" class="form-control" value="1" min="0" />
        </div>
      </div>

      <label class="form-label mt-2">Описание</label>
      <textarea id="m_desc" class="form-control" rows="3"></textarea>

      <label class="form-label mt-2">Статы (по желанию)</label>
      <textarea id="m_stats" class="form-control" rows="2" placeholder="Напр. +2 AC, 1d6"></textarea>
    `,
    async () => {
      const id = requireCharacterId();
      if (!id) return;

      const payload = {
        name: document.getElementById("m_name").value,
        description: document.getElementById("m_desc").value,
        stats: document.getElementById("m_stats").value,
        qty: intOrNull(document.getElementById("m_qty").value) ?? 1,
      };

      const base = `/characters/${id}/items`;
      const path = isEdit ? `${base}/${existing.id}` : base;
      const method = isEdit ? "PATCH" : "POST";

      await api(path, { method, body: JSON.stringify(payload) });
      await loadSheet(false);
    }
  );

  if (existing) {
    document.getElementById("m_name").value = existing.name || "";
    document.getElementById("m_desc").value = existing.description || "";
    document.getElementById("m_stats").value = existing.stats || "";
    document.getElementById("m_qty").value = String(existing.qty ?? 1);
  }
}

function openSpellModal(kind, existing = null) {
  const labels = {
    spell: "Заклинание",
    ability: "Способность",
    passive: "Пассивное умение",
  };

  const isEdit = !!existing;
  const title = `${isEdit ? "Редактировать" : "Добавить"} ${labels[kind] || ""}`.trim();
  const defaultApCost = kind === "spell" ? 5 : 1;

  openModal(
    title,
    `
      <label class="form-label">Название</label>
      <input id="m_name" class="form-control" />
      <div class="row g-2 mt-1">
        <div class="col-4">
          <label class="form-label">Уровень</label>
          <input id="m_level" type="number" class="form-control" min="0" value="0" />
        </div>
        <div class="col-4">
          <label class="form-label">Очки действия</label>
          <input id="m_ap_cost" type="number" class="form-control" min="0" value="${defaultApCost}" />
        </div>
      </div>
      <label class="form-label mt-2">Описание</label>
      <textarea id="m_desc" class="form-control" rows="3"></textarea>
      <div class="row g-2 mt-1">
        <div class="col-6">
          <label class="form-label">Дальность</label>
          <input id="m_range" class="form-control" />
        </div>
        <div class="col-6">
          <label class="form-label">Длительность</label>
          <input id="m_duration" class="form-control" />
        </div>
      </div>
      <div class="row g-2 mt-2">
        <div class="col-4">
          <label class="form-label">HP</label>
          <input id="m_cost_hp" class="form-control" placeholder="напр. 3x-5, 10%, 1/2" />
        </div>
        <div class="col-4">
          <label class="form-label">Мана</label>
          <input id="m_cost_mana" class="form-control" placeholder="напр. 5, 2x, 10%" />
        </div>
        <div class="col-4">
          <label class="form-label">Энергия</label>
          <input id="m_cost_energy" class="form-control" placeholder="напр. 1, 1/2, x" />
        </div>
      </div>

      <div class="hint mt-2">
        Формулы: x = уровень. Примеры: HP = 3x-5, Мана = 10%, Энергия = 1/2
      </div>
    `,
    async () => {
      const id = requireCharacterId();
      if (!id) return;

      const payload = {
        name: document.getElementById("m_name").value,
        level: intOrNull(document.getElementById("m_level").value) ?? 0,
        description: document.getElementById("m_desc").value,
        range: document.getElementById("m_range").value,
        duration: document.getElementById("m_duration").value,
        ap_cost: intOrNull(document.getElementById("m_ap_cost").value) ?? defaultApCost,
        cost: buildCostString({
          hp: document.getElementById("m_cost_hp").value,
          mana: document.getElementById("m_cost_mana").value,
          energy: document.getElementById("m_cost_energy").value,
        }),
      };

      const base = kind === "spell" ? `/characters/${id}/spells` : `/characters/${id}/abilities`;
      const path = isEdit ? `${base}/${existing.id}` : base;
      const method = isEdit ? "PATCH" : "POST";

      await api(path, { method, body: JSON.stringify(payload) });
      await loadSheet(false);
    }
  );

  if (existing) {
    document.getElementById("m_name").value = existing.name || "";
    document.getElementById("m_level").value = String(existing.level ?? 0);
    document.getElementById("m_ap_cost").value = String(existing.ap_cost ?? defaultApCost);
    document.getElementById("m_desc").value = existing.description || "";
    document.getElementById("m_range").value = existing.range || "";
    document.getElementById("m_duration").value = existing.duration || "";

    const parts = parseCostParts(existing.cost || "");
    document.getElementById("m_cost_hp").value = parts.hp || "";
    document.getElementById("m_cost_mana").value = parts.mana || "";
    document.getElementById("m_cost_energy").value = parts.energy || "";
  }
}

function openStateModal(existing = null) {
  const isEdit = !!existing;
  const title = isEdit ? "Редактировать состояние" : "Добавить состояние";

  openModal(
    title,
    `
      <label class="form-label">Название</label>
      <input id="m_name" class="form-control" />
          <label class="form-label mt-2">Описание</label>
          <textarea id="m_desc" class="form-control" rows="3"
            placeholder="Что делает это состояние"></textarea>
      <div class="row g-2 mt-1">
        <div class="col-6">
          <label class="form-label">HP стоимость</label>
          <input id="m_hp_cost" type="number" class="form-control" value="0" />
        </div>
        <div class="col-6">
          <label class="form-label">Длительность</label>
          <input id="m_duration" class="form-control" />
        </div>
      </div>
      <div class="form-check mt-2">
        <input class="form-check-input" type="checkbox" value="" id="m_active" checked>
        <label class="form-check-label" for="m_active">Активно</label>
      </div>
    `,
    async () => {
      const id = requireCharacterId();
      if (!id) return;

      const payload = {
        name: document.getElementById("m_name").value,
        description: document.getElementById("m_desc").value,
        hp_cost: intOrNull(document.getElementById("m_hp_cost").value) ?? 0,
        duration: document.getElementById("m_duration").value,
        is_active: document.getElementById("m_active").checked,
      };

      const base = `/characters/${id}/states`;
      const path = isEdit ? `${base}/${existing.id}` : base;
      const method = isEdit ? "PATCH" : "POST";

      await api(path, { method, body: JSON.stringify(payload) });

      // новое активное состояние (горение, замерзание и т.п.) сразу бьёт по HP
      if (!isEdit && payload.is_active && payload.hp_cost) {
        await applyStateHpCost(payload.hp_cost, payload.name);
      }

      await loadSheet(false);
    }
  );

  if (existing) {
    document.getElementById("m_name").value = existing.name || "";
    document.getElementById("m_desc").value = existing.description || "";
    document.getElementById("m_hp_cost").value = String(existing.hp_cost ?? 0);
    document.getElementById("m_duration").value = existing.duration || "";
    document.getElementById("m_active").checked = !!existing.is_active;
  }
}

el("btnAddItem")?.addEventListener("click", () => openItemModal());
document.getElementById("btnAddSpell")?.addEventListener("click", () => openSpellModal("spell"));
document.getElementById("btnAddAbility")?.addEventListener("click", () => openSpellModal("ability"));
document.getElementById("btnAddPassiveAbility")?.addEventListener("click", () => openSpellModal("passive"));
document.getElementById("btnAddState")?.addEventListener("click", () => openStateModal());
document.getElementById("btnCombatAddState")?.addEventListener("click", () => openStateModal());

// ===== Loaders
async function loadMe() {
  state.me = await api("/me");
  renderAccountBadge();
  el("btnDevPanel")?.classList.toggle("d-none", !state.me.is_dev);
}

function renderAccountBadge() {
  const badge = el("accountBadge");
  if (!badge) return;
  const me = state.me;
  if (!me) {
    badge.classList.add("d-none");
    return;
  }
  const label = me.username ? `@${me.username}` : (me.display_name || "Аккаунт");
  badge.textContent = label;
  el("menuAccount").textContent = label;
  badge.classList.remove("d-none");
}

async function loadTemplates() {
  state.templates = await api("/templates");
  state.activeTemplateId = loadActiveTemplateId();
  // если шаблон удалили — сброс
  if (state.activeTemplateId && !state.templates.find((t) => t.id === state.activeTemplateId)) {
    state.activeTemplateId = null;
    localStorage.removeItem("activeTemplateId");
  }
  applyTemplateToUI();
}

async function loadCampaigns() {
  state.campaigns = await api("/campaigns");
  renderCampaignSelectOptions();
  renderMessagesBadge();
}

function renderCampaignSelectOptions() {
  const sel = el("f_campaign");
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = `<option value="">Без кампании</option>`;
  state.campaigns.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = c.is_dm ? `${c.name} (я ДМ)` : c.name;
    sel.appendChild(opt);
  });
  sel.value = current;
}

async function loadCharacters() {
  state.characters = await api("/characters");
  const sel = el("characterSelect");
  sel.innerHTML = "";

  const own = state.characters.filter((c) => c.is_own);
  const dmVisible = state.characters.filter((c) => !c.is_own);

  own.forEach((c) => {
    const opt = document.createElement("option");
    opt.value = c.id;
    opt.textContent = `${c.name} · ур. ${c.level}`;
    sel.appendChild(opt);
  });

  // персонажи из кампаний, где я ДМ — сгруппированы по владельцу, чтобы
  // не путать со своими персонажами в том же выпадающем списке
  const byOwner = new Map();
  dmVisible.forEach((c) => {
    const key = c.owner_name || "Игрок";
    if (!byOwner.has(key)) byOwner.set(key, []);
    byOwner.get(key).push(c);
  });
  byOwner.forEach((chars, ownerName) => {
    const group = document.createElement("optgroup");
    group.label = ownerName;
    chars.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = `${c.name} · ур. ${c.level}`;
      group.appendChild(opt);
    });
    sel.appendChild(group);
  });

  if (!state.chId && own.length > 0) {
    state.chId = own[0].id;
  }
  if (state.chId) sel.value = state.chId;
  updateDeleteCharacterButtonState();
}

async function loadSheet(showStatus = true) {
  const id = currentChId();
  document.body.classList.toggle("is-empty-sheet", !id);
  if (!id) {
    state.sheet = null;
    setStatus("");
    document.body.classList.remove("is-loading");
    setConnectionState("ok"); // приложение загрузилось, персонажей просто пока нет
    return;
  }

  if (showStatus) setStatus("Загрузка…");
  const sheet = await api(`/characters/${id}/sheet`);
  if (id !== currentChId()) return;
  state.sheet = sheet;

  // template attached to character (server). If absent, keep UI template from localStorage
  if (state.sheet?.template?.id) setActiveTemplateId(Number(state.sheet.template.id));
  else if (state.activeTemplateId == null) setActiveTemplateId(loadActiveTemplateId());
  else applyTemplateToUI();


  const ch = state.sheet.character;
  const option = el("characterSelect").selectedOptions[0];
  if (option) option.textContent = `${ch.name} · ур. ${ch.level}`;
  const entry = state.characters.find(c => c.id === id);
  if (entry) Object.assign(entry, { name: ch.name, level: ch.level });
  fillInput("f_name", ch.name);
  fillInput("f_race", ch.race);
  fillInput("f_klass", ch.klass);
  fillInput("f_gender", ch.gender);
  fillInput("f_level", ch.level);
  fillInput("f_xp", ch.xp);
  fillInput("f_xp_per_level", ch.xp_per_level);
  fillInput("f_campaign", ch.campaign_id ?? "");
  updateGroupBattleTabVisibility();

  updateXpToNextUI();

  fillInput("f_gold", ch.gold);
  fillInput("f_silver", ch.silver);
  fillInput("f_copper", ch.copper);
  updateMoneyPreview(ch);

  fillInput("f_hp", ch.hp);
  fillInput("f_hp_max", ch.hp_max);
  fillInput("f_hp_per_level", ch.hp_per_level);

  fillInput("f_mana", ch.mana);
  fillInput("f_mana_max", ch.mana_max);
  fillInput("f_mana_per_level", ch.mana_per_level);

  fillInput("f_energy", ch.energy);
  fillInput("f_energy_max", ch.energy_max);
  fillInput("f_energy_per_level", ch.energy_per_level);

  fillInput("f_level_up_rules", ch.level_up_rules);

  fillStatInputs("statsPersonality", ch);
  fillStatInputs("statsCombat", ch);

  fillInput("f_ap_current", loadCurrentActionPoints());
  fillInput("f_attack_live", ch.attack ?? 0);

  // экипировка: берём с сервера и кладём в draft
    state.equipDraft = { ...(state.sheet.equipment || {}) };
    renderEquipUI();


  renderCustomFields();

  // Inventory (with qty)
  renderList(
    "invList",
    (state.sheet.items || []).map((it) => ({
      ...it,
      preview: `${(it.qty ?? 1) > 1 ? `x${it.qty}` : ""}${it.stats ? `${(it.qty ?? 1) > 1 ? " · " : ""}${escapeHtml(it.stats)}` : ""}`.trim(),
    })),
    async (it) => {
      await api(`/characters/${id}/items/${it.id}`, { method: "DELETE" });
      await loadSheet(false);
    },
    {
      icon: "bi-backpack",
      clamp: true,
      onEdit: (it) => openItemModal(it),
    }
  );

  // Spells
  const spellsRows = sortFavoritesFirst(
    markFavorites(
      (state.sheet.spells || []).map((s) => ({
        ...s,
        preview: formatSpellPreview(s),
      })),
      "spells"
    )
  );

  renderList(
    "spellsList",
    spellsRows,
    async (s) => {
      await api(`/characters/${id}/spells/${s.id}`, { method: "DELETE" });
      await loadSheet(false);
    },
    {
      icon: "bi-stars",
      clamp: true,
      onUse: async (s) => applyCostToCharacter(s.cost, s.name || "Заклинание", s.ap_cost),
      onEdit: (s) => openSpellModal("spell", s),
      onFavorite: async (s) => {
        toggleFavorite("spells", s.id);
        await loadSheet(false);
      },
    }
  );

  // States
  renderList(
    "statesList",
    (state.sheet.states || []).map((s) => ({
      ...s,
      preview: `${s.is_active ? "Активно" : "Неактивно"}${s.duration ? ` · ${s.duration}` : ""}${s.hp_cost ? ` · HP ${s.hp_cost}` : ""}`,
    })),
    async (s) => {
      await api(`/characters/${id}/states/${s.id}`, { method: "DELETE" });
      await loadSheet(false);
    },
    {
      icon: "bi-activity",
      clamp: true,
      onEdit: (s) => openStateModal(s),
    }
  );

  // Abilities (optional split into passive/active if the containers exist)
  const allAbilities = state.sheet.abilities || [];
  const passive = allAbilities.filter((a) => (a.cost || "").toLowerCase().includes("passive"));
  const active = allAbilities.filter((a) => !(a.cost || "").toLowerCase().includes("passive"));

  if (el("passiveAbilitiesList")) {
    const passiveRows = sortFavoritesFirst(
      markFavorites(
        passive.map((a) => ({
          ...a,
          preview: formatSpellPreview(a),
        })),
        "passiveAbilities"
      )
    );

    renderList(
      "passiveAbilitiesList",
      passiveRows,
      async (a) => {
        await api(`/characters/${id}/abilities/${a.id}`, { method: "DELETE" });
        await loadSheet(false);
      },
      {
        icon: "bi-shield-check",
        clamp: true,
        onEdit: (a) => openSpellModal("passive", a),
        onFavorite: async (a) => {
          toggleFavorite("passiveAbilities", a.id);
          await loadSheet(false);
        },
      }
    );
  }

  if (el("abilitiesList")) {
    const activeRows = sortFavoritesFirst(
      markFavorites(
        active.map((a) => ({
          ...a,
          preview: formatSpellPreview(a),
        })),
        "abilities"
      )
    );

    renderList(
      "abilitiesList",
      activeRows,
      async (a) => {
        await api(`/characters/${id}/abilities/${a.id}`, { method: "DELETE" });
        await loadSheet(false);
      },
      {
        icon: "bi-lightning-fill",
        clamp: true,
        onUse: async (a) => applyCostToCharacter(a.cost, a.name || "Умение", a.ap_cost),
        onEdit: (a) => openSpellModal("ability", a),
        onFavorite: async (a) => {
          toggleFavorite("abilities", a.id);
          await loadSheet(false);
        },
      }
    );
  }
  // Summons
  if (el("summonsList")) {
    const ch = state.sheet.character || {};
    renderList(
      "summonsList",
      (state.sheet.summons || []).map((s) => {
        const r = calcSummonStats(ch, s);
        return {
          ...s,
          preview: `HP ${r.hp} · M ${r.mana} · E ${r.energy} · ATK ${r.atk} · DEF ${r.def} · Ini ${r.initiative} · L ${r.luck} · S ${r.steps} · R ${r.attackRange} · x${r.count}${s.duration ? ` · ${s.duration}` : ""}`,
        };
      }),
      async (s) => {
        const id = currentChId();
        await api(`/characters/${id}/summons/${s.id}`, { method: "DELETE" });
        await loadSheet(false);
      },
      {
        icon: "bi-person-plus",
        clamp: true,
        onEdit: (s) => openSummonModal(s),
      }
    );
  }
  updateCombatHudFromSheet();
  updateCharacterHero();
  renderCombatQuickLists();
  renderCombatStates();
  renderCombatRound();
  renderCombatLog();
  document.body.classList.remove("is-loading");
  document.querySelector(".save-row").classList.remove("is-dirty");
  setStatus("");
  setConnectionState("ok");
}

function formatCostPretty(costStr) {
  const parts = parseCostParts(costStr);

  return [
    parts.hp ? `❤️ ${parts.hp}` : "",
    parts.mana ? `🔷 ${parts.mana}` : "",
    parts.energy ? `🟡 ${parts.energy}` : "",
  ].filter(Boolean).join(" ");
}

function formatSpellPreview(spell) {
  const parts = [
    spell.level !== undefined && spell.level !== null
      ? `<span class="spell-meta"><i class="bi bi-stars"></i><span>Ур. ${escapeHtml(spell.level)}</span></span>`
      : "",

    spell.range
      ? `<span class="spell-meta"><i class="bi bi-bullseye"></i><span>${escapeHtml(spell.range)}</span></span>`
      : "",

    spell.duration
      ? `<span class="spell-meta"><i class="bi bi-hourglass-split"></i><span>${escapeHtml(spell.duration)}</span></span>`
      : "",

    spell.cost
      ? `<span class="spell-meta spell-meta--cost">${escapeHtml(formatCostPretty(spell.cost))}</span>`
      : "",

    spell.ap_cost
      ? `<span class="spell-meta spell-meta--cost"><i class="bi bi-lightning"></i> ${escapeHtml(spell.ap_cost)} ОД</span>`
      : "",
  ].filter(Boolean);

  return parts.join("");
}

function getFavoriteStorageKey(kind) {
  const chId = currentChId() || "nochar";
  return `favorites:${chId}:${kind}`;
}

function loadFavorites(kind) {
  try {
    const raw = localStorage.getItem(getFavoriteStorageKey(kind));
    const arr = JSON.parse(raw || "[]");
    return new Set(Array.isArray(arr) ? arr.map(Number) : []);
  } catch {
    return new Set();
  }
}

function saveFavorites(kind, idsSet) {
  try {
    localStorage.setItem(
      getFavoriteStorageKey(kind),
      JSON.stringify(Array.from(idsSet))
    );
  } catch {}
}

function isFavorite(kind, id) {
  return loadFavorites(kind).has(Number(id));
}

function toggleFavorite(kind, id) {
  const ids = loadFavorites(kind);
  const numId = Number(id);

  if (ids.has(numId)) ids.delete(numId);
  else ids.add(numId);

  saveFavorites(kind, ids);
}

function markFavorites(rows, kind) {
  return (rows || []).map((row) => ({
    ...row,
    favorite: isFavorite(kind, row.id),
    favoriteKind: kind,
  }));
}

function sortFavoritesFirst(rows) {
  return [...(rows || [])].sort((a, b) => {
    const favDiff = Number(!!b.favorite) - Number(!!a.favorite);
    if (favDiff !== 0) return favDiff;

    const levelDiff = Number(b.level || 0) - Number(a.level || 0);
    if (levelDiff !== 0) return levelDiff;

    return String(a.name || "").localeCompare(String(b.name || ""), "ru");
  });
}

function formatGenderLabel(value) {
  if (value === "female") return "Женщина";
  if (value === "male") return "Мужчина";
  return "Не указано";
}

function updateCharacterHero() {
  const ch = state.sheet?.character;
  if (!ch) return;

  const name = el("f_name").value.trim();
  const race = el("f_race").value.trim();
  const klass = el("f_klass").value.trim();
  const gender = el("f_gender").value;
  const level = Number(el("f_level")?.value || ch.level || 1);
  const xp = Number(el("f_xp")?.value || ch.xp || 0);

  const heroName = el("heroCharacterName");
  const heroRace = el("heroCharacterRace");
  const heroClass = el("heroCharacterClass");
  const heroGender = el("heroCharacterGender");
  const heroLevel = el("heroCharacterLevel");
  const heroXp = el("heroCharacterXp");

  if (heroName) heroName.textContent = name || "Без имени";
  heroRace.textContent = race || (!klass && !gender ? "Укажите расу и класс в разделе «О персонаже»" : "");
  heroClass.textContent = klass;
  heroGender.textContent = gender ? formatGenderLabel(gender) : "";
  if (heroLevel) heroLevel.textContent = String(level || 1);
  const target = getXpPerLevel();
  el("xpFill").parentElement.hidden = !target;
  heroXp.textContent = target
    ? `${xp.toLocaleString("ru-RU")} / ${target.toLocaleString("ru-RU")} XP`
    : `${xp.toLocaleString("ru-RU")} XP`;
  el("xpFill").style.width = target ? `${Math.max(0, Math.min(100, 100 * xp / target))}%` : "0%";
}

function fillMoneyInputsFromState() {
  const ch = state.sheet?.character;
  if (!ch) return;

  el("f_gold").value = String(ch.gold ?? 0);
  el("f_silver").value = String(ch.silver ?? 0);
  el("f_copper").value = String(ch.copper ?? 0);

  updateMoneyPreview({
    gold: ch.gold ?? 0,
    silver: ch.silver ?? 0,
    copper: ch.copper ?? 0,
  });
}

async function boot() {
  try {
    await loadMe();
    await loadTemplates();
    await loadCampaigns();
    wireMessagesPolling();
    wireGroupBattlePolling();
    await loadCharacters();
    await loadSheet();

    loadBattleUiState();
    updateBattleButton();
    wireBattleControls();
    wireArmorEditor();
    renderCombatRound();
    renderCombatLog();

    wireCombatHud();
    wireCombatQuickButtons();
    wireCombatSwipe();
    wireCombatExpandableQuickRows();
    wireLongPressRepeat();
    wireResourceLongTapAdjust();
    wireCombatInnerTabs();
    wireCombatSheet();
    wireCombatStates();
    wireCombatModeCollapse();
    wireCombatModeLongTap();
    wireCombatCompactMode();
    wireBaseResourcesToggle();
    updateCombatModeSummary();
    updateCombatHudFromSheet();
    syncBaseResourcesWithCombatMode();

    fillMoneyInputsFromState();
    wireFabMenu();
    wireTopbarMenu();
    wireMoneyInputs();
    wireTabSwipe();

      // XP / Level wiring
      el("btnAddXp")?.addEventListener("click", addXpAndHandleLevelUp);
      el("applyRest")?.addEventListener("click", async () => {
        await applyRest();
        restModal?.hide();
      });
      el("applyMove")?.addEventListener("click", async () => {
        await applyMovement();
        moveModal?.hide();
      });

      el("applyDamage")?.addEventListener("click", applyDamageFromModal);

      el("applyResourceAdjust")?.addEventListener("click", applyResourceAdjustFromModal);
      // чтобы "осталось до уровня" обновлялось при правке XP и XP-per-level
      el("f_xp")?.addEventListener("input", updateXpToNextUI);
      el("f_xp_per_level")?.addEventListener("input", updateXpToNextUI);
      ["f_name", "f_race", "f_klass", "f_gender", "f_level", "f_xp", "f_xp_per_level"].forEach((id) => {
        el(id)?.addEventListener("input", updateCharacterHero);
        el(id)?.addEventListener("change", updateCharacterHero);
      });

    tabSwitch(activeTabs()[0]);
  } catch (e) {
    console.error(e);
    setStatus("Не удалось загрузить лист. Обновите страницу.");
    setConnectionState("error");
    alert(e.message);
  }
}

boot();


// +/- для ресурсов (HP/Mana/Energy) — кнопки с data-target/data-step
document.addEventListener("click", (e) => {
  const btn = e.target.closest("button.step-btn");
  if (!btn) return;

  const step = parseInt(btn.dataset.step || "0", 10);

  let input = null;
  if (btn.dataset.target) {
    input = document.getElementById(btn.dataset.target);
  } else {
    input = btn.parentElement?.querySelector("input");
  }
  if (!input) return;

  const current = parseInt(String(input.value || "0"), 10) || 0;
  const next = current + step;

  // если это стат — оставляем как раньше, можно в минус
  const isStat = !btn.dataset.target;
  if (isStat) {
    input.value = String(next);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }

  // если это ресурс — ограничиваем от 0 до max
  const targetId = btn.dataset.target;
  const max = getResourceMax(targetId);

  if (next < 0) {
    showBattleError("Недостаточно HP / маны / энергии");
    return;
  }

  if (max !== null && next > max) {
    showBattleError("Нельзя восстановить выше максимума");
    return;
  }

  input.value = String(next);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

// Восстановление HP/маны/энергии сверх максимума — та же логика, что и
// quickApplyResource, но без ограничения по max (только не ниже 0)
function overfillResource(targetId, amount) {
  const input = el(targetId);
  if (!input || !Number.isFinite(amount) || amount === 0) return;

  const current = Number(input.value || 0);
  const next = Math.max(0, current + amount);
  input.value = String(next);
  input.dispatchEvent(new Event("input", { bubbles: true }));

  const sign = amount > 0 ? "+" : "";
  const labels = { f_hp: "HP", f_mana: "Mana", f_energy: "Energy" };
  const chipSel = { f_hp: ".combat-chip.hp", f_mana: ".combat-chip.mana", f_energy: ".combat-chip.energy" }[targetId];
  const fx = targetId === "f_hp" ? (amount > 0 ? "is-heal-flash" : "is-hit") : targetId === "f_mana" ? "is-mana-flash" : "is-energy-flash";
  const kind = targetId === "f_hp" ? (amount > 0 ? "heal" : "damage") : targetId === "f_mana" ? "mana" : "energy";

  if (chipSel) {
    playCombatChipFx(chipSel, fx);
    showCombatFloat(chipSel, `${sign}${amount}`, kind);
  }

  appendBattleLog(`⤴ ${labels[targetId] || targetId} сверх максимума: ${sign}${amount}`);
  scheduleCombatAutosave();
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-overheal-target]");
  if (!btn) return;

  const targetId = btn.getAttribute("data-overheal-target");
  const raw = prompt("На сколько восстановить (можно выше максимума)? Отрицательное число — забрать.", "");
  if (raw === null) return;

  const amount = Number(raw);
  if (!Number.isFinite(amount)) return;

  overfillResource(targetId, amount);
});

// ===== Конструктор вкладок =====

const builderState = {
  tabs: [],          // [{key,title,sections:[{title,fields:[...]}]}]
  selectedTab: null,
  selectedSection: null,
  selectedField: null,
};

function bEl(id) { return document.getElementById(id); }

function openBuilder() {
  document.body.classList.add("builder-open");
  bEl("builderModal").classList.remove("d-none");
  if (!bEl("builderTplName").value) {
    bEl("builderTplName").value = `Мой шаблон ${new Date().toLocaleDateString()}`;
  }
  renderBuilder();
}

function closeBuilder() {
  document.body.classList.remove("builder-open");
  bEl("builderModal").classList.add("d-none");
}

function slugKey(s) {
  return String(s || "")
    .trim()
    .toLowerCase()
    .replaceAll(" ", "_")
    .replace(/[^a-z0-9_]/g, "");
}

function renderBuilder() {
  // Tabs
  const tabsRoot = bEl("builderTabs");
  tabsRoot.innerHTML = "";
  builderState.tabs.forEach((t) => {
    const div = document.createElement("div");
    div.className = "builder-item" + (builderState.selectedTab === t.key ? " active" : "");
    div.innerHTML = `
      <div>${escapeHtml(t.title)}</div>
      <button class="btn btn-outline-light btn-sm" type="button" data-bdel="tab" data-bkey="${escapeHtml(t.key)}">🗑</button>
    `;
    div.addEventListener("click", (e) => {
      if (e.target.closest("[data-bdel]")) return;
      builderState.selectedTab = t.key;
      builderState.selectedSection = null;
      builderState.selectedField = null;
      renderBuilder();
    });
    tabsRoot.appendChild(div);
  });

  // Sections
  const secRoot = bEl("builderSections");
  secRoot.innerHTML = "";
  const tab = builderState.tabs.find(x => x.key === builderState.selectedTab);
  const sections = tab?.sections || [];
  sections.forEach((s, idx) => {
    const skey = `${tab.key}::${idx}`;
    const div = document.createElement("div");
    div.className = "builder-item" + (builderState.selectedSection === skey ? " active" : "");
    div.innerHTML = `
      <div>${escapeHtml(s.title)}</div>
      <button class="btn btn-outline-light btn-sm" type="button" data-bdel="section" data-bkey="${escapeHtml(skey)}">🗑</button>
    `;
    div.addEventListener("click", (e) => {
      if (e.target.closest("[data-bdel]")) return;
      builderState.selectedSection = skey;
      builderState.selectedField = null;
      renderBuilder();
    });
    secRoot.appendChild(div);
  });

  // Fields
  const fRoot = bEl("builderFields");
  fRoot.innerHTML = "";
  let fields = [];
  if (tab && builderState.selectedSection) {
    const idx = Number(builderState.selectedSection.split("::")[1]);
    fields = tab.sections?.[idx]?.fields || [];
  }
  fields.forEach((f, idx) => {
    const fkey = `${builderState.selectedSection}::${idx}`;
    const div = document.createElement("div");
    div.className = "builder-item" + (builderState.selectedField === fkey ? " active" : "");
    div.innerHTML = `
      <div>${escapeHtml(f.label)} <span class="muted">(${escapeHtml(f.key)} · ${escapeHtml(f.type)})</span></div>
      <button class="btn btn-outline-light btn-sm" type="button" data-bdel="field" data-bkey="${escapeHtml(fkey)}">🗑</button>
    `;
    div.addEventListener("click", (e) => {
      if (e.target.closest("[data-bdel]")) return;
      builderState.selectedField = fkey;
      // заполнить редактор
      bEl("builderFieldLabel").value = f.label || "";
      bEl("builderFieldKey").value = f.key || "";
      bEl("builderFieldType").value = f.type || "text";
      bEl("builderFieldDefault").value = f.default ?? "";
      renderBuilder();
    });
    fRoot.appendChild(div);
  });

  // JSON preview
  const cfg = buildTemplateConfigFromBuilder();
  bEl("builderJson").textContent = JSON.stringify(cfg, null, 2);
}

function buildTemplateConfigFromBuilder() {
  // основной список вкладок: твои базовые + custom + все кастомные
  const base = ["main", "stats", "inv", "custom"];
  const customTabs = builderState.tabs.map(t => ({
    key: t.key,
    title: t.title,
    sections: t.sections || [],
  }));

  return {
    tabs: base,
    custom_tabs: customTabs,
  };
}

function addTab() {
  const title = prompt("Название вкладки?", "Заметки");
  if (!title) return;
  const key = slugKey("tab_" + title);
  builderState.tabs.push({ key, title, sections: [] });
  builderState.selectedTab = key;
  builderState.selectedSection = null;
  builderState.selectedField = null;
  renderBuilder();
}

function addSection() {
  const tab = builderState.tabs.find(x => x.key === builderState.selectedTab);
  if (!tab) return alert("Сначала выбери вкладку.");
  const title = prompt("Название раздела?", "Раздел");
  if (!title) return;
  tab.sections.push({ title, fields: [] });
  builderState.selectedSection = `${tab.key}::${tab.sections.length - 1}`;
  builderState.selectedField = null;
  renderBuilder();
}

function addField() {
  const tab = builderState.tabs.find(x => x.key === builderState.selectedTab);
  if (!tab || !builderState.selectedSection) return alert("Сначала выбери вкладку и раздел.");
  const idx = Number(builderState.selectedSection.split("::")[1]);
  const sec = tab.sections[idx];

  const label = prompt("Название поля (label)?", "Поле");
  if (!label) return;
  const key = slugKey(prompt("Ключ поля (key)?", "my_field") || "my_field");
  const type = prompt("Тип (text / textarea / number / checkbox)?", "text") || "text";

  sec.fields.push({ key, label, type: type.toLowerCase(), default: type === "number" ? 0 : "" });
  builderState.selectedField = `${builderState.selectedSection}::${sec.fields.length - 1}`;
  renderBuilder();
}

function applyFieldEdits() {
  if (!builderState.selectedField) return alert("Выбери поле.");
  const tab = builderState.tabs.find(x => x.key === builderState.selectedTab);
  const secIdx = Number(builderState.selectedSection.split("::")[1]);
  const fieldIdx = Number(builderState.selectedField.split("::")[2]);
  const field = tab.sections[secIdx].fields[fieldIdx];

  field.label = bEl("builderFieldLabel").value.trim() || field.label;
  field.key = slugKey(bEl("builderFieldKey").value.trim() || field.key);
  field.type = (bEl("builderFieldType").value || "text").toLowerCase();
  const d = bEl("builderFieldDefault").value;
  field.default = field.type === "number" ? (parseInt(d || "0", 10) || 0) : (field.type === "checkbox" ? Boolean(d === "true" || d === "1") : d);

  renderBuilder();
}

function deleteBuilderEntity(kind, bkey) {
  if (kind === "tab") {
    builderState.tabs = builderState.tabs.filter(t => t.key !== bkey);
    if (builderState.selectedTab === bkey) {
      builderState.selectedTab = null;
      builderState.selectedSection = null;
      builderState.selectedField = null;
    }
  } else if (kind === "section") {
    const tab = builderState.tabs.find(x => x.key === builderState.selectedTab);
    if (!tab) return;
    const idx = Number(bkey.split("::")[1]);
    tab.sections.splice(idx, 1);
    builderState.selectedSection = null;
    builderState.selectedField = null;
  } else if (kind === "field") {
    const tab = builderState.tabs.find(x => x.key === builderState.selectedTab);
    if (!tab) return;
    const secIdx = Number(bkey.split("::")[1]);
    const fieldIdx = Number(bkey.split("::")[2]);
    tab.sections[secIdx].fields.splice(fieldIdx, 1);
    builderState.selectedField = null;
  }
  renderBuilder();
}

async function saveBuilderAsTemplateAndApply() {
  const chId = currentChId();
  if (!chId) return alert("Нет выбранного персонажа.");

  const name = bEl("builderTplName").value.trim() || "Мой шаблон";
  const config = buildTemplateConfigFromBuilder();

  // 1) создаём шаблон
  const tpl = await api("/templates", {
    method: "POST",
    body: JSON.stringify({ name, config }),
  });

  // ожидаем, что api вернёт {id, name, config}
  const templateId = tpl?.id;
  if (!templateId) return alert("Не получил id шаблона от сервера.");

  // 2) применяем к персонажу
  await api(`/characters/${chId}/apply-template`, {
    method: "POST",
    body: JSON.stringify({ template_id: templateId }),
  });

  closeBuilder();
  await loadSheet(true);
  setStatus("Шаблон применён ✅");
}

// wiring
document.addEventListener("click", (e) => {
  const del = e.target.closest("[data-bdel]");
  if (del) {
    e.preventDefault();
    deleteBuilderEntity(del.dataset.bdel, del.dataset.bkey);
  }
});

el("btnBuilder")?.addEventListener("click", openBuilder);
bEl("builderClose")?.addEventListener("click", closeBuilder);
bEl("builderModal")?.querySelector(".modalx-backdrop")?.addEventListener("click", closeBuilder);

bEl("builderAddTab")?.addEventListener("click", addTab);
bEl("builderAddSection")?.addEventListener("click", addSection);
bEl("builderAddField")?.addEventListener("click", addField);
bEl("builderApplyField")?.addEventListener("click", applyFieldEdits);
bEl("builderSave")?.addEventListener("click", saveBuilderAsTemplateAndApply);

document.addEventListener("DOMContentLoaded", () => {
  const closeBtn = document.getElementById("builderClose");
  const modal = document.getElementById("builderModal");
  const backdrop = modal?.querySelector(".modalx-backdrop");

  function closeBuilderModal() {
    modal?.classList.add("d-none");
  }

  closeBtn?.addEventListener("click", closeBuilderModal);
  backdrop?.addEventListener("click", closeBuilderModal);
});

// ===== Donate button (DonationAlerts) =====
document.addEventListener("DOMContentLoaded", () => {
  const DONATE_URL = "https://www.donationalerts.com/r/d4rkl1";
  const btn = document.getElementById("btnDonate");
  if (!btn) return;

  btn.setAttribute("href", DONATE_URL);
  btn.setAttribute("target", "_blank");
  btn.setAttribute("rel", "noopener noreferrer");

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();

    if (window.Telegram?.WebApp?.openLink) {
      window.Telegram.WebApp.openLink(DONATE_URL, { try_instant_view: false });
      return;
    }

    window.open(DONATE_URL, "_blank", "noopener,noreferrer");
  });
});

function getResourceMax(targetId) {
  if (targetId === "f_ap_current") {
    return Number(getStatInputByKey("action_points")?.value || 0);
  }

  const map = {
    f_hp: "f_hp_max",
    f_mana: "f_mana_max",
    f_energy: "f_energy_max",
  };
  const maxId = map[targetId];
  return maxId ? Number(el(maxId)?.value || 0) : null;
}

function appendBattleLog(text) {
  if (!text) return;
  state.battleLog = [String(text), ...(state.battleLog || [])].slice(0, 20);
  try {
    localStorage.setItem("battleLog", JSON.stringify(state.battleLog));
  } catch {}
  renderCombatLog();

  // персистентная история на сервере — не блокирует UI, не мешает при ошибке сети
  const id = currentChId();
  if (id) {
    api(`/characters/${id}/log`, { method: "POST", body: JSON.stringify({ text: String(text) }) }).catch((e) =>
      console.error("Action log save failed:", e)
    );
  }
}

function getCombatLogType(text) {
  const s = String(text || "").toLowerCase();

  if (!s) return "system";

  if (
    s.includes("⛔") ||
    s.includes("недостаточно") ||
    s.includes("нельзя")
  ) {
    return "error";
  }

  if (
    s.includes("💥") ||
    s.includes("урона") ||
    s.includes("получено")
  ) {
    return "damage";
  }

  if (
    s.includes("💚") ||
    s.includes("восстановлено") ||
    s.includes("лечение")
  ) {
    return "heal";
  }

  if (
    s.includes("🔷") ||
    s.includes("маны")
  ) {
    return "mana";
  }

  if (
    s.includes("🟡") ||
    s.includes("энергии")
  ) {
    return "energy";
  }

  if (
    s.includes("✨") ||
    s.includes("заклин") ||
    s.includes("умение")
  ) {
    return "magic";
  }

  return "system";
}

function playCombatChipFx(selector, className) {
  const chip = document.querySelector(selector);
  if (!chip) return;

  chip.classList.remove(className);
  void chip.offsetWidth;
  chip.classList.add(className);

  setTimeout(() => {
    chip.classList.remove(className);
  }, 500);
}

function loadBattleUiState() {
  try {
    const savedRound = Number(localStorage.getItem("battleRound") || 1);
    state.battleRound = Number.isFinite(savedRound) && savedRound > 0 ? savedRound : 1;
  } catch {
    state.battleRound = 1;
  }

  try {
    const savedLog = JSON.parse(localStorage.getItem("battleLog") || "[]");
    state.battleLog = Array.isArray(savedLog) ? savedLog : [];
  } catch {
    state.battleLog = [];
  }

    try {
    const savedInBattle = localStorage.getItem("inBattle");
    state.inBattle = savedInBattle === "1";
  } catch {
    state.inBattle = false;
  }
}

function saveBattleMode() {
  try {
    localStorage.setItem("inBattle", state.inBattle ? "1" : "0");
  } catch {}
}

function saveBattleRound() {
  try {
    localStorage.setItem("battleRound", String(state.battleRound || 1));
  } catch {}
}

function renderCombatLog() {
  const root = el("combatLog");
  if (!root) return;

  const rows = state.battleLog || [];
  if (!rows.length) {
    root.innerHTML = `<div class="combat-log-empty">Лог пуст.</div>`;
    return;
  }

  root.innerHTML = rows
    .map((row) => {
      const type = getCombatLogType(row);
      return `<div class="combat-log-item ${type}">${escapeHtml(row)}</div>`;
    })
    .join("");
}

function renderCombatRound() {
  const node = el("combatRoundBadge");
  const prevBtn = el("btnPrevRound");
  const nextBtn = el("btnNextRound");

  if (!node) return;

  if (!state.inBattle) {
    node.textContent = "Бой не начат";
    prevBtn?.classList.add("d-none");
    nextBtn?.classList.add("d-none");
    return;
  }

  node.textContent = `Раунд ${state.battleRound || 1}`;
  prevBtn?.classList.remove("d-none");
  nextBtn?.classList.remove("d-none");
}

function showBattleError(text) {
  appendBattleLog(`⛔ ${text}`);
  showBattleToast(text, "error");
}

let battleToastTimer = null;

function showBattleToast(text, kind = "info") {
  let node = el("battleToast");

  if (!node) {
    node = document.createElement("div");
    node.id = "battleToast";
    node.setAttribute("role", "status");
    node.className = "battle-toast";
    document.body.appendChild(node);
  }

  node.textContent = text;
  node.className = `battle-toast show ${kind}`;

  clearTimeout(battleToastTimer);
  battleToastTimer = setTimeout(() => {
    node.classList.remove("show");
  }, 2200);
}

function updateBattleButton() {
  const btn = el("btnBattle");
  if (!btn) return;
  btn.textContent = state.inBattle ? "Закончить бой" : "Начать бой";
}

function startBattle() {
  state.inBattle = true;
  state.battleRound = 1;
  state.battleLog = [];

  saveBattleRound();
  saveBattleMode();

  try {
    localStorage.setItem("battleLog", JSON.stringify(state.battleLog));
  } catch {}

  appendBattleLog("⚔️ Бой начат");
  renderCombatRound();
  renderCombatLog();
  updateBattleButton();
  focusBattleMode();
}

function endBattle() {
  state.inBattle = false;
  state.battleRound = 1;
  state.battleLog = [];

  saveBattleRound();
  saveBattleMode();

  try {
    localStorage.removeItem("battleLog");
  } catch {}

  renderCombatLog();
  renderCombatRound();
  updateBattleButton();
}

function focusBattleMode() {
  const body = el("combatModeBody");
  const card = document.querySelector(".combat-mode-card");
  if (!body || !card) return;

  setCombatOpen(true);
  setCombatInnerTab("actions");
  document.querySelector('[data-combat-tab="spells"]')?.click();
  card.scrollIntoView({ behavior: "smooth", block: "start" });
}

function updateCombatHudFromSheet() {
  const apMax = Number(getStatInputByKey("action_points")?.value || 0);
  const apCurrent = Number(el("f_ap_current")?.value || 0);
  const ch = state.sheet?.character;
  if (!ch) return;

  const hp = Number(el("f_hp")?.value || 0);
  const hpMax = Number(el("f_hp_max")?.value || 0);

  const mana = Number(el("f_mana")?.value || 0);
  const manaMax = Number(el("f_mana_max")?.value || 0);

  const energy = Number(el("f_energy")?.value || 0);
  const energyMax = Number(el("f_energy_max")?.value || 0);

  const atk = Number(el("f_attack_live")?.value || ch.attack || 0);
  const { perm, temp } = getArmorValues();

  ch.hp = hp;
  ch.hp_max = hpMax;
  ch.mana = mana;
  ch.mana_max = manaMax;
  ch.energy = energy;
  ch.energy_max = energyMax;
  ch.attack = atk;
  ch.perm_armor = perm;
  ch.temp_armor = temp;

  const hpRatio = hpMax > 0 ? Math.max(0, Math.min(100, (hp / hpMax) * 100)) : 0;
  const manaRatio = manaMax > 0 ? Math.max(0, Math.min(100, (mana / manaMax) * 100)) : 0;
  const energyRatio = energyMax > 0 ? Math.max(0, Math.min(100, (energy / energyMax) * 100)) : 0;

  const hpEl = el("hud_hp");
  hpEl.textContent = String(hp);
  el("hud_hp_max").textContent = String(hpMax);

  const manaEl = el("hud_mana");
  manaEl.textContent = String(mana);
  el("hud_mana_max").textContent = String(manaMax);

  const energyEl = el("hud_energy");
  energyEl.textContent = String(energy);
  el("hud_energy_max").textContent = String(energyMax);

  const atkEl = el("hud_attack");
  if (atkEl) atkEl.textContent = String(atk);

  const armorEl = el("hud_armor");
  if (armorEl) armorEl.textContent = `${perm}+${temp}`;

  const apEl = el("hud_ap");
  if (apEl) apEl.textContent = `${apCurrent}/${apMax}`;

  el("summaryHp").textContent = `${hp}/${hpMax}`;
  el("summaryMana").textContent = `${mana}/${manaMax}`;
  el("summaryEnergy").textContent = `${energy}/${energyMax}`;
  el("summaryAp").textContent = `${apCurrent}/${apMax}`;

  const apRatio = apMax > 0 ? Math.max(0, Math.min(100, (apCurrent / apMax) * 100)) : 0;
  const apBar = el("hud_ap_bar");
  if (apBar) apBar.style.width = `${apRatio}%`;

  document.querySelector(".combat-chip.ap")?.classList.toggle("is-empty", apCurrent <= 0);

  const hpBar = el("hud_hp_bar");
  if (hpBar) hpBar.style.width = `${hpRatio}%`;

  const manaBar = el("hud_mana_bar");
  if (manaBar) manaBar.style.width = `${manaRatio}%`;

  const energyBar = el("hud_energy_bar");
  if (energyBar) energyBar.style.width = `${energyRatio}%`;

  const hpChip = document.querySelector(".combat-chip.hp");
  const manaChip = document.querySelector(".combat-chip.mana");
  const energyChip = document.querySelector(".combat-chip.energy");

  const hpRatioState = hpMax > 0 ? hp / hpMax : 0;
  const manaRatioState = manaMax > 0 ? mana / manaMax : 0;
  const energyRatioState = energyMax > 0 ? energy / energyMax : 0;

  hpChip?.classList.toggle("is-low", hpRatioState > 0 && hpRatioState <= 0.3);
  manaChip?.classList.toggle("is-low", manaRatioState > 0 && manaRatioState <= 0.25);
  energyChip?.classList.toggle("is-low", energyRatioState > 0 && energyRatioState <= 0.25);

  hpChip?.classList.toggle("is-empty", hp <= 0);
  manaChip?.classList.toggle("is-empty", mana <= 0);
  energyChip?.classList.toggle("is-empty", energy <= 0);

  hpChip?.classList.toggle("is-critical", hpRatioState > 0 && hpRatioState <= 0.25);

  updateCombatModeSummary();
}

async function applyRest() {
  const level = Number(state.sheet?.character?.level || 1);

  const hpMax = Number(el("f_hp_max")?.value || 0);
  const manaMax = Number(el("f_mana_max")?.value || 0);
  const energyMax = Number(el("f_energy_max")?.value || 0);

  const hp = Number(el("f_hp")?.value || 0);
  const mana = Number(el("f_mana")?.value || 0);
  const energy = Number(el("f_energy")?.value || 0);

  // формулы: 50%, 1/2, 0.3 (=30% от max), 3x (x = уровень), +-
  const maxes = { hp_max: hpMax, mana_max: manaMax, energy_max: energyMax };
  const addHp = evalCostExpr("hp", el("rest_hp")?.value, maxes, level);
  const addMana = evalCostExpr("mana", el("rest_mana")?.value, maxes, level);
  const addEnergy = evalCostExpr("energy", el("rest_energy")?.value, maxes, level);

  const newHp = Math.max(0, Math.min(hpMax, hp + addHp));
  const newMana = Math.max(0, Math.min(manaMax, mana + addMana));
  const newEnergy = Math.max(0, Math.min(energyMax, energy + addEnergy));

  el("f_hp").value = String(newHp);
  el("f_mana").value = String(newMana);
  el("f_energy").value = String(newEnergy);

    if (newHp > hp) {
      playCombatChipFx(".combat-chip.hp", "is-heal-flash");
      showCombatFloat(".combat-chip.hp", `+${newHp - hp}`, "heal");
    }

    if (newMana > mana) {
      playCombatChipFx(".combat-chip.mana", "is-mana-flash");
      showCombatFloat(".combat-chip.mana", `+${newMana - mana}`, "mana");
    }

    if (newEnergy > energy) {
      playCombatChipFx(".combat-chip.energy", "is-energy-flash");
      showCombatFloat(".combat-chip.energy", `+${newEnergy - energy}`, "energy");
    }

  el("f_hp").dispatchEvent(new Event("input", { bubbles: true }));
  el("f_mana").dispatchEvent(new Event("input", { bubbles: true }));
  el("f_energy").dispatchEvent(new Event("input", { bubbles: true }));

  appendBattleLog(`🛌 Отдых: HP +${newHp - hp}, Mana +${newMana - mana}, Energy +${newEnergy - energy}`);

  updateCombatHudFromSheet();
  scheduleCombatAutosave();
}

async function applyMovement() {
  const percent = Number(el("move_energy_percent")?.value || 0);

  const energyMax = Number(el("f_energy_max")?.value || 0);
  const energy = Number(el("f_energy")?.value || 0);

  const cost = Math.floor(energyMax * percent / 100);
  const newEnergy = Math.max(0, energy - cost);

  if (cost <= 0) {
    showBattleError("Задай корректный процент перемещения");
    return;
  }

  el("f_energy").value = String(newEnergy);
  el("f_energy").dispatchEvent(new Event("input", { bubbles: true }));

  if (newEnergy < energy) {
    playCombatChipFx(".combat-chip.energy", "is-energy-flash");
    showCombatFloat(".combat-chip.energy", `-${energy - newEnergy}`, "energy");
  }

  appendBattleLog(`👣 Перемещение: Energy -${energy - newEnergy}`);

  updateCombatHudFromSheet();
  scheduleCombatAutosave();
}

function wireCombatHud() {
  ["f_hp", "f_hp_max", "f_mana", "f_mana_max", "f_energy", "f_energy_max", "f_attack_live", "f_ap_current"].forEach((id) => {
    el(id)?.addEventListener("input", updateCombatHudFromSheet);
    el(id)?.addEventListener("change", updateCombatHudFromSheet);
  });

  el("f_ap_current")?.addEventListener("input", () => saveCurrentActionPoints(el("f_ap_current").value));
}

function quickApplyResource(targetId, delta) {
  const input = el(targetId);
  if (!input) return;

  const current = Number(input.value || 0);
  const nextRaw = current + Number(delta || 0);
  const max = getResourceMax(targetId);

  if (nextRaw < 0) {
    showBattleError("Недостаточно ресурса");
    return;
  }

  if (max !== null && nextRaw > max) {
    showBattleError("Нельзя выше максимума");
    return;
  }

  input.value = String(nextRaw);
  input.dispatchEvent(new Event("input", { bubbles: true }));

    if (targetId === "f_hp") {
    if (delta < 0) {
      playCombatChipFx(".combat-chip.hp", "is-hit");
      showCombatFloat(".combat-chip.hp", String(delta), "damage");
    }
    if (delta > 0) {
      playCombatChipFx(".combat-chip.hp", "is-heal-flash");
      showCombatFloat(".combat-chip.hp", `+${delta}`, "heal");
    }
  }

  if (targetId === "f_mana") {
    playCombatChipFx(".combat-chip.mana", "is-mana-flash");
    showCombatFloat(".combat-chip.mana", delta > 0 ? `+${delta}` : String(delta), "mana");
  }

  if (targetId === "f_energy") {
    playCombatChipFx(".combat-chip.energy", "is-energy-flash");
    showCombatFloat(".combat-chip.energy", delta > 0 ? `+${delta}` : String(delta), "energy");
  }

  if (targetId === "f_hp" && delta < 0 && navigator.vibrate) {
    navigator.vibrate(30);
  }
  if (targetId === "f_hp") {
    if (delta < 0) appendBattleLog(`💥 Получено ${Math.abs(delta)} урона`);
    if (delta > 0) appendBattleLog(`💚 Восстановлено ${delta} HP`);
  } else if (targetId === "f_mana") {
    if (delta < 0) appendBattleLog(`🔷 Потрачено ${Math.abs(delta)} маны`);
    if (delta > 0) appendBattleLog(`🔷 Восстановлено ${delta} маны`);
  } else if (targetId === "f_energy") {
    if (delta < 0) appendBattleLog(`🟡 Потрачено ${Math.abs(delta)} энергии`);
    if (delta > 0) appendBattleLog(`🟡 Восстановлено ${delta} энергии`);
  }

  scheduleCombatAutosave();
}

function wireCombatQuickButtons() {
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-quick-target]");
    if (!btn) return;

    const targetId = btn.getAttribute("data-quick-target");
    const step = Number(btn.getAttribute("data-quick-step") || 0);

    if (!targetId || !Number.isFinite(step)) return;
    quickApplyResource(targetId, step);
  });
}

function clearCombatSwipeState(chip) {
  if (!chip) return;
  chip.classList.remove("is-swiping", "swipe-left", "swipe-right");
  chip.style.removeProperty("transform");
}

function resolveCombatSwipeDelta(dx) {
  const abs = Math.abs(dx);

  if (abs < 36) return 0;
  if (abs >= 90) return dx > 0 ? 5 : -5;
  return dx > 0 ? 1 : -1;
}

function wireSwipeForCombatChip(selector, targetId) {
  const chip = document.querySelector(selector);
  if (!chip) return;

  chip.classList.add("swipe-enabled");

  let startX = 0;
  let startY = 0;
  let currentX = 0;
  let active = false;
  let locked = false;

  const onPointerDown = (e) => {
    // не начинаем свайп с кнопок
    if (e.target.closest("button")) return;

    active = true;
    locked = false;
    startX = e.clientX;
    startY = e.clientY;
    currentX = 0;

    chip.classList.add("is-swiping");
  };

  const onPointerMove = (e) => {
    if (!active) return;

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;

    // если это скорее вертикальный жест — отпускаем
    if (!locked) {
      if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
        active = false;
        clearCombatSwipeState(chip);
        return;
      }
      if (Math.abs(dx) > 8) {
        locked = true;
      }
    }

    if (!locked) return;

    currentX = dx;
    const limited = Math.max(-42, Math.min(42, dx));

    chip.classList.toggle("swipe-left", limited < -10);
    chip.classList.toggle("swipe-right", limited > 10);
    chip.style.transform = `translateX(${limited}px) scale(.985)`;
  };

  const finish = () => {
    if (!active && !locked) {
      clearCombatSwipeState(chip);
      return;
    }

    const delta = resolveCombatSwipeDelta(currentX);
    clearCombatSwipeState(chip);

    active = false;
    locked = false;
    currentX = 0;

    if (!delta) return;
    quickApplyResource(targetId, delta);
  };

  const cancel = () => {
    active = false;
    locked = false;
    currentX = 0;
    clearCombatSwipeState(chip);
  };

  chip.addEventListener("pointerdown", onPointerDown);
  chip.addEventListener("pointermove", onPointerMove);
  chip.addEventListener("pointerup", finish);
  chip.addEventListener("pointercancel", cancel);
  chip.addEventListener("lostpointercapture", cancel);
}

function wireCombatSwipe() {
  wireSwipeForCombatChip(".combat-chip.hp", "f_hp");
  wireSwipeForCombatChip(".combat-chip.mana", "f_mana");
  wireSwipeForCombatChip(".combat-chip.energy", "f_energy");
}

function wireCombatExpandableQuickRows() {
  const selectors = [
    ".combat-chip.hp",
    ".combat-chip.mana",
    ".combat-chip.energy",
  ];

  const chips = selectors
    .map((selector) => document.querySelector(selector))
    .filter(Boolean);

  if (!chips.length) return;

  const syncExpandedState = () => {
    chips.forEach((chip) => {
      const toggle = chip.querySelector(".combat-chip-toggle");
      if (!toggle) return;
      toggle.setAttribute("aria-expanded", chip.classList.contains("is-expanded") ? "true" : "false");
    });
  };

  const collapseAllExcept = (currentChip = null) => {
    chips.forEach((chip) => {
      if (chip !== currentChip) {
        chip.classList.remove("is-expanded");
      }
    });
    syncExpandedState();
  };

  chips.forEach((chip) => {
    chip.addEventListener("click", (e) => {
      const toggleBtn = e.target.closest(".combat-chip-toggle");

      // если нажали на любую другую кнопку внутри карточки — не трогаем раскрытие
      if (e.target.closest("button") && !toggleBtn) return;

      const willOpen = !chip.classList.contains("is-expanded");
      collapseAllExcept(willOpen ? chip : null);
      chip.classList.toggle("is-expanded", willOpen);
      syncExpandedState();
    });
  });

  document.addEventListener("click", (e) => {
    const insideChip = e.target.closest(".combat-chip.hp, .combat-chip.mana, .combat-chip.energy");
    if (!insideChip) {
      collapseAllExcept(null);
    }
  });

  syncExpandedState();
}

function triggerRepeatableAction(btn) {
  if (!btn) return;

  // step-btn
  if (btn.classList.contains("step-btn")) {
    const step = parseInt(btn.dataset.step || "0", 10);

    let input = null;
    if (btn.dataset.target) {
      input = document.getElementById(btn.dataset.target);
    } else {
      input = btn.parentElement?.querySelector("input");
    }
    if (!input) return;

    const current = parseInt(String(input.value || "0"), 10) || 0;
    const next = current + step;

    const isStat = !btn.dataset.target;
    if (isStat) {
      input.value = String(next);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      return;
    }

    const targetId = btn.dataset.target;
    const max = getResourceMax(targetId);

    if (next < 0) return;
    if (max !== null && next > max) return;

    input.value = String(next);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }

  // quick buttons
  if (btn.hasAttribute("data-quick-target")) {
    const targetId = btn.getAttribute("data-quick-target");
    const step = Number(btn.getAttribute("data-quick-step") || 0);

    if (!targetId || !Number.isFinite(step)) return;
    quickApplyResource(targetId, step);
    return;
  }

  // compact-mode buttons
  if (btn.hasAttribute("data-compact-action")) {
    const action = btn.getAttribute("data-compact-action");

    if (action === "rest") {
      restModal?.show();
      return;
    }

    if (action === "move") {
      moveModal?.show();
      return;
    }

    if (action === "armor") {
      openArmorModal();
    }
    return;
  }
}

function wireLongPressRepeat() {
  const HOLD_DELAY = 300;
  const REPEAT_EVERY = 120;

  let holdTimer = null;
  let repeatTimer = null;
  let activeBtn = null;
  let longPressTriggered = false;

  const clearTimers = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    if (repeatTimer) {
      clearInterval(repeatTimer);
      repeatTimer = null;
    }
  };

  const stopHold = () => {
    clearTimers();

    if (activeBtn) {
      activeBtn.classList.remove("is-holding");
    }

    activeBtn = null;
    longPressTriggered = false;
  };

  const startHold = (btn) => {
    if (!btn) return;

    activeBtn = btn;
    longPressTriggered = false;
    activeBtn.classList.add("is-holding");

    holdTimer = setTimeout(() => {
      longPressTriggered = true;

      triggerRepeatableAction(activeBtn);

      repeatTimer = setInterval(() => {
        triggerRepeatableAction(activeBtn);
      }, REPEAT_EVERY);
    }, HOLD_DELAY);
  };

  document.addEventListener("pointerdown", (e) => {
    const btn = e.target.closest(".step-btn, .combat-quick-btn, .combat-action-btn, .combat-mini-btn");
    if (!btn) return;

    // не трогаем кнопки, которые не стоит повторять
    const compactAction = btn.getAttribute("data-compact-action");
    if (compactAction === "rest" || compactAction === "move" || compactAction === "armor") return;

    startHold(btn);
  });

  document.addEventListener("pointerup", stopHold);
  document.addEventListener("pointercancel", stopHold);
  document.addEventListener("pointerleave", stopHold);

  document.addEventListener("dragstart", stopHold);
  window.addEventListener("blur", stopHold);

  // блокируем "обычный клик" после long-press,
  // чтобы не было лишнего +1 / -1 при отпускании
  document.addEventListener("click", (e) => {
    if (!longPressTriggered) return;

    const btn = e.target.closest(".step-btn, .combat-quick-btn, .combat-action-btn, .combat-mini-btn");
    if (!btn) return;

    e.preventDefault();
    e.stopPropagation();

    longPressTriggered = false;
  }, true);
}

function wireResourceLongTapAdjust() {
  const map = [
    { selector: ".combat-chip.hp", target: "f_hp", label: "HP" },
    { selector: ".combat-chip.mana", target: "f_mana", label: "Мана" },
    { selector: ".combat-chip.energy", target: "f_energy", label: "Энергия" },
  ];

  map.forEach(({ selector, target, label }) => {
    const chip = document.querySelector(selector);
    if (!chip) return;

    let timer = null;
    let moved = false;
    let startX = 0;
    let startY = 0;

    chip.addEventListener("pointerdown", (e) => {
      if (e.target.closest("button")) return;

      moved = false;
      startX = e.clientX;
      startY = e.clientY;

      timer = setTimeout(() => {
        timer = null;
        openResourceAdjustModal(target, label);
      }, 450);
    });

    chip.addEventListener("pointermove", (e) => {
      if (!timer) return;

      const dx = Math.abs(e.clientX - startX);
      const dy = Math.abs(e.clientY - startY);

      if (dx > 10 || dy > 10) {
        moved = true;
        clearTimeout(timer);
        timer = null;
      }
    });

    const clear = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    chip.addEventListener("pointerup", clear);
    chip.addEventListener("pointercancel", clear);
    chip.addEventListener("pointerleave", clear);
  });
}

function getActionPointsStorageKey() {
  return `apCurrent:${currentChId() || "nochar"}`;
}

function loadCurrentActionPoints() {
  const max = Number(getStatInputByKey("action_points")?.value || 0);

  try {
    const saved = Number(localStorage.getItem(getActionPointsStorageKey()) || max);
    return Number.isFinite(saved) ? Math.max(0, saved) : max;
  } catch {
    return max;
  }
}

function saveCurrentActionPoints(value) {
  try {
    localStorage.setItem(getActionPointsStorageKey(), String(Math.max(0, Number(value) || 0)));
  } catch {}
}

function resetActionPointsToMax() {
  const max = Number(getStatInputByKey("action_points")?.value || 0);
  const input = el("f_ap_current");
  if (!input) return;

  input.value = String(max);
  saveCurrentActionPoints(max);
  updateCombatHudFromSheet();
}


function renderCombatQuickLists() {
  const id = currentChId();
  if (!id || !state.sheet) return;

  const q = String(el("combatSearch")?.value || "").trim().toLowerCase();

  const spells = sortFavoritesFirst(
      markFavorites(
        (state.sheet.spells || [])
          .filter(s => !q || (String(s.name || "").toLowerCase().includes(q) || String(s.description || "").toLowerCase().includes(q)))
          .map((s) => ({
            ...s,
            preview: formatSpellPreview(s),
          })),
        "spells"
      )
    );

    const abilities = sortFavoritesFirst(
      markFavorites(
        (state.sheet.abilities || [])
          .filter(a => !q || (String(a.name || "").toLowerCase().includes(q) || String(a.description || "").toLowerCase().includes(q)))
          .map((a) => ({
            ...a,
            preview: formatSpellPreview(a),
          })),
        "abilities"
      )
    );
  // Заклинания (use = списать cost)
  renderList(
    "combatQuickSpells",
    spells,
    async (s) => {
      await api(`/characters/${id}/spells/${s.id}`, { method: "DELETE" });
      await loadSheet(false);
    },
    { icon: "bi-stars", clamp: true, onUse: async (s) => applyCostToCharacter(s.cost, s.name || "Заклинание", s.ap_cost) }
  );

  // Умения (use = списать cost)
  renderList(
    "combatQuickAbilities",
    abilities,
    async (a) => {
      await api(`/characters/${id}/abilities/${a.id}`, { method: "DELETE" });
      await loadSheet(false);
    },
    { icon: "bi-lightning-fill", clamp: true, onUse: async (a) => applyCostToCharacter(a.cost, a.name || "Умение", a.ap_cost) }
  );
}

function renderCombatStates() {
  const root = el("combatStatesList");
  const states = state.sheet?.states || [];
  if (!root) return;

  if (!states.length) {
    root.innerHTML = `<div class="combat-state-empty">Нет активных состояний.</div>`;
    return;
  }

  root.innerHTML = states.map((s) => {
    const duration = String(s.duration || "").trim();
    const hpCost = Number(s.hp_cost || 0);
    const active = !!s.is_active;

    return `
      <div class="combat-state-chip" data-state-id="${s.id}">
        <span class="combat-state-name">${escapeHtml(s.name || "Состояние")}</span>
        <span class="combat-state-meta">
          ${active ? "активно" : "неактивно"}
          ${duration ? ` · ${escapeHtml(duration)}` : ""}
          ${hpCost ? ` · HP ${hpCost}` : ""}
        </span>

        <div class="combat-state-actions">
          <button class="combat-state-btn" type="button" data-state-act="tick" title="Минус ход">−1</button>
          <button class="combat-state-btn" type="button" data-state-act="toggle" title="Вкл/выкл">⟳</button>
          <button class="combat-state-btn" type="button" data-state-act="delete" title="Удалить">×</button>
        </div>
      </div>
    `;
  }).join("");
}

function parseDurationValue(raw) {
  const s = String(raw || "").trim();
  const m = s.match(/^(\d+)(.*)$/);
  if (!m) return null;

  return {
    value: Number(m[1]),
    suffix: m[2] || "",
  };
}

async function applyStateHpCost(hpCost, stateName) {
  const id = currentChId();
  if (!id || !state.sheet?.character) return;

  const ch = state.sheet.character;
  const hp = Number(ch.hp || 0);
  const hpMax = Number(ch.hp_max || 0);
  const cost = Number(hpCost || 0);
  if (!cost) return;

  let nextHp = Math.max(0, hp - cost);
  if (hpMax > 0) nextHp = Math.min(hpMax, nextHp);
  if (nextHp === hp) return;

  await api(`/characters/${id}`, { method: "PATCH", body: JSON.stringify({ hp: nextHp }) });
  ch.hp = nextHp; // держим локальное состояние в курсе для следующих вызовов в этом же батче
  appendBattleLog(`🩸 ${stateName || "Состояние"}: HP ${cost > 0 ? "-" : "+"}${Math.abs(cost)}`);
}

async function combatStateTick(stateId) {
  const chId = currentChId();
  const states = state.sheet?.states || [];
  const st = states.find((x) => Number(x.id) === Number(stateId));
  if (!chId || !st) return;

  // активное состояние (горение, замерзание и т.п.) бьёт по HP каждый ход,
  // пока действует — не только в момент добавления
  if (st.is_active && st.hp_cost) {
    await applyStateHpCost(st.hp_cost, st.name);
  }

  const parsed = parseDurationValue(st.duration);
  if (!parsed) {
    await loadSheet(false);
    return;
  }

  const nextValue = parsed.value - 1;

  if (nextValue <= 0) {
    await api(`/characters/${chId}/states/${stateId}`, { method: "DELETE" });
  } else {
    await api(`/characters/${chId}/states/${stateId}`, {
      method: "PATCH",
      body: JSON.stringify({
        duration: `${nextValue}${parsed.suffix}`,
      }),
    });
  }

  await loadSheet(false);
}

async function combatStateToggle(stateId) {
  const chId = currentChId();
  const states = state.sheet?.states || [];
  const st = states.find((x) => Number(x.id) === Number(stateId));
  if (!chId || !st) return;

  await api(`/characters/${chId}/states/${stateId}`, {
    method: "PATCH",
    body: JSON.stringify({
      is_active: !st.is_active,
    }),
  });

  await loadSheet(false);
}

async function combatStateDelete(stateId) {
  const chId = currentChId();
  if (!chId) return;

  await api(`/characters/${chId}/states/${stateId}`, { method: "DELETE" });
  await loadSheet(false);
}

async function combatNextTurn() {
  const states = state.sheet?.states || [];
  for (const st of states) {
    if (st.is_active && st.hp_cost) {
      await applyStateHpCost(st.hp_cost, st.name);
    }

    const parsed = parseDurationValue(st.duration);
    if (!parsed) continue;

    const nextValue = parsed.value - 1;
    if (nextValue <= 0) {
      await api(`/characters/${currentChId()}/states/${st.id}`, { method: "DELETE" });
    } else {
      await api(`/characters/${currentChId()}/states/${st.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          duration: `${nextValue}${parsed.suffix}`,
        }),
      });
    }
  }

  await loadSheet(false);
}

async function combatClearStates() {
  const states = state.sheet?.states || [];
  for (const st of states) {
    await api(`/characters/${currentChId()}/states/${st.id}`, { method: "DELETE" });
  }

  await loadSheet(false);
}

function wireCombatStates() {
  el("btnNextTurn")?.addEventListener("click", combatNextTurn);
  el("btnClearStates")?.addEventListener("click", combatClearStates);

  document.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-state-act]");
    if (btn) {
      const chip = btn.closest("[data-state-id]");
      const stateId = chip?.getAttribute("data-state-id");
      const act = btn.getAttribute("data-state-act");

      if (!stateId) return;

      if (act === "tick") return combatStateTick(stateId);
      if (act === "toggle") return combatStateToggle(stateId);
      if (act === "delete") return combatStateDelete(stateId);
      return;
    }

    const chip = e.target.closest(".combat-state-chip");
    if (!chip) return;

    const stateId = Number(chip.getAttribute("data-state-id"));
    if (!stateId) return;

    const st = (state.sheet?.states || []).find((x) => Number(x.id) === stateId);
    if (!st) return;

    openStateModal(st);
  });
}

function wireCombatSheet() {
  document.addEventListener("click", (e) => {
    const tabBtn = e.target.closest("[data-combat-tab]");
    if (!tabBtn) return;

    document.querySelectorAll("[data-combat-tab]").forEach(b => b.classList.remove("active"));
    tabBtn.classList.add("active");

    const tab = tabBtn.getAttribute("data-combat-tab");
    el("combatQuickSpells")?.classList.toggle("d-none", tab !== "spells");
    el("combatQuickAbilities")?.classList.toggle("d-none", tab !== "abilities");
  });

  el("combatSearch")?.addEventListener("input", renderCombatQuickLists);
}

function updateCombatModeSummary() {
  const ch = state.sheet?.character;
  const node = el("combatModeSummary");
  if (!ch || !node) return;

  const attack = Number(ch.attack || 0);
  const armor = Number(ch.perm_armor || 0);
  const bonus = Number(ch.temp_armor || 0);
  node.textContent = `Урон ${attack}  ·  Броня ${armor}${bonus ? ` + ${bonus}` : ""}`;
}

function setCombatOpen(open) {
  el("combatModeBody").classList.toggle("d-none", !open);
  document.querySelector(".combat-mode-card").classList.toggle("is-open", open);
  el("combatModeToggle").setAttribute("aria-expanded", String(open));
  if (open) setBaseResourcesCollapsed(true);
}

function wireCombatModeCollapse() {
  el("combatModeToggle").addEventListener("click", () => {
    setCombatOpen(el("combatModeBody").classList.contains("d-none"));
  });
}

function wireCombatModeLongTap() {
  const elToggle = el("combatModeToggle");
  if (!elToggle) return;

  let timer = null;
  let longTriggered = false;

  const start = () => {
    longTriggered = false;
    timer = setTimeout(() => {
      longTriggered = true;

      setCombatOpen(true);
      setCombatInnerTab("actions");
      document.querySelector('[data-combat-tab="spells"]')?.click();
    }, 500);
  };

  const cancel = () => {
    clearTimeout(timer);
  };

  elToggle.addEventListener("touchstart", start, { passive: true });
  elToggle.addEventListener("touchend", (event) => {
    cancel();
    if (longTriggered && event.cancelable) event.preventDefault();
  }, { passive: false });
  elToggle.addEventListener("touchmove", cancel);
  elToggle.addEventListener("touchcancel", cancel);
}

function setTopbarMenuOpen(open) {
  const menu = el("topbarMenu");
  const btn = el("btnTopbarMenu");
  if (!menu || !btn) return;

  menu.classList.toggle("d-none", !open);
  btn.setAttribute("aria-expanded", open ? "true" : "false");
  btn.setAttribute("aria-label", open ? "Закрыть меню" : "Открыть меню");
}

function wireTopbarMenu() {
  const btn = el("btnTopbarMenu");
  const menu = el("topbarMenu");

  if (!btn || !menu) return;

  setTopbarMenuOpen(false);

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();

    const willOpen = menu.classList.contains("d-none");
    setTopbarMenuOpen(willOpen);
  });

  menu.addEventListener("click", (e) => {
    const item = e.target.closest(".topbar-menu-item");
    if (!item) return;

    setTopbarMenuOpen(false);
  });

  document.addEventListener("click", (e) => {
    const insideMenu = e.target.closest("#topbarMenu");
    const insideBtn = e.target.closest("#btnTopbarMenu");

    if (!insideMenu && !insideBtn) {
      setTopbarMenuOpen(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !menu.classList.contains("d-none")) {
      setTopbarMenuOpen(false);
      btn.focus();
    }
  });
}

function setCombatCompactMode(enabled) {
  const body = el("combatModeBody");
  const card = document.querySelector(".combat-mode-card");
  const btn = el("btnCombatCompact");

  if (!body || !card || !btn) return;

  body.classList.toggle("is-compact", !!enabled);
  card.classList.toggle("is-compact", !!enabled);
  btn.setAttribute("aria-pressed", enabled ? "true" : "false");
  btn.textContent = enabled ? "Полный режим" : "Мини-режим";

  if (enabled) {
    setBaseResourcesCollapsed(true);
  }

  try {
    localStorage.setItem("combatCompactMode", enabled ? "1" : "0");
  } catch {}
}

function getCombatCompactMode() {
  try {
    return localStorage.getItem("combatCompactMode") === "1";
  } catch {
    return false;
  }
}

function wireCombatCompactMode() {
  const btn = el("btnCombatCompact");
  const body = el("combatModeBody");

  if (!btn || !body) return;

  setCombatCompactMode(getCombatCompactMode());

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();

    const next = !body.classList.contains("is-compact");
    setCombatCompactMode(next);
    setCombatOpen(true);
  });

  document.addEventListener("click", (e) => {
    const compactBtn = e.target.closest("[data-compact-action]");
    if (!compactBtn) return;

    const action = compactBtn.getAttribute("data-compact-action");

    if (action === "damage") {
      damageModal?.show();
      return;
    }

    if (action === "rest") {
      restModal?.show();
      return;
    }

    if (action === "move") {
      moveModal?.show();
      return;
    }

    if (action === "armor") {
      openArmorModal();
    }
  });
}

function wireBattleControls() {
  el("btnBattle")?.addEventListener("click", () => {
    if (state.inBattle) {
      endBattle();
    } else {
      startBattle();
    }
  });

  el("btnNextRound")?.addEventListener("click", () => {
    if (!state.inBattle) {
      showBattleError("Сначала начни бой");
      return;
    }

    state.battleRound = (state.battleRound || 1) + 1;
    saveBattleRound();
    renderCombatRound();
    resetActionPointsToMax();
    appendBattleLog(`🔄 Раунд ${state.battleRound}`);
  });

  el("btnPrevRound")?.addEventListener("click", () => {
    if (!state.inBattle) {
      showBattleError("Сначала начни бой");
      return;
    }

    state.battleRound = Math.max(1, (state.battleRound || 1) - 1);
    saveBattleRound();
    renderCombatRound();
    appendBattleLog(`↩️ Раунд ${state.battleRound}`);
  });
}

document.addEventListener("click", (e) => {
  const clearBtn = e.target.closest("#btnClearCombatLog");
  if (!clearBtn) return;

  e.preventDefault();
  e.stopPropagation();

  state.battleLog = [];

  try {
    localStorage.removeItem("battleLog");
  } catch {}

  renderCombatLog();
});

function getStatInputByKey(key) {
  return document.querySelector(`#statsCombat input[data-key="${key}"]`);
}

function getArmorValues() {
  const perm = Math.max(0, intOrNull(getStatInputByKey("perm_armor")?.value) ?? 0);
  const temp = Math.max(0, intOrNull(getStatInputByKey("temp_armor")?.value) ?? 0);
  return { perm, temp };
}

function setArmorValues(perm, temp) {
  const permInput = getStatInputByKey("perm_armor");
  const tempInput = getStatInputByKey("temp_armor");

  if (permInput) permInput.value = String(Math.max(0, perm));
  if (tempInput) tempInput.value = String(Math.max(0, temp));
}

function syncArmorModalInputs() {
  const { perm, temp } = getArmorValues();
  el("armor_perm_input").value = String(perm);
  el("armor_temp_input").value = String(temp);
}

function updateArmorHudFromInputs() {
  const { perm, temp } = getArmorValues();

  if (state.sheet?.character) {
    state.sheet.character.perm_armor = perm;
    state.sheet.character.temp_armor = temp;
  }

  el("hud_armor").textContent = `${perm}+${temp}`;
  updateCombatModeSummary();
}

function openArmorModal() {
  syncArmorModalInputs();
  armorModal?.show();
}

async function applyArmorChanges() {
  const perm = Math.max(0, intOrNull(el("armor_perm_input")?.value) ?? 0);
  const temp = Math.max(0, intOrNull(el("armor_temp_input")?.value) ?? 0);

  setArmorValues(perm, temp);
  updateArmorHudFromInputs();
  appendBattleLog(`🛡 Броня: ${perm}+${temp}`);

  scheduleCombatAutosave({
    perm_armor: perm,
    temp_armor: temp,
  });
}

function wireArmorEditor() {
  const armorChip = document.querySelector("#hud_armor")?.closest(".combat-chip");
  armorChip?.classList.add("armor-clickable");

  armorChip?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    openArmorModal();
  });

  el("applyArmor")?.addEventListener("click", async () => {
    await applyArmorChanges();
    armorModal?.hide();
  });

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-armor-act]");
    if (!btn) return;

    const [kind, action] = String(btn.getAttribute("data-armor-act") || "").split(":");
    const inputId = kind === "perm" ? "armor_perm_input" : "armor_temp_input";
    const input = el(inputId);
    if (!input) return;

    let current = intOrNull(input.value) ?? 0;

    if (action === "reset") {
      current = 0;
    } else {
      current = Math.max(0, current + Number(action || 0));
    }

    input.value = String(current);
  });
}

const damageModalEl = el("damageModal");
const damageModal = damageModalEl ? new bootstrap.Modal(damageModalEl) : null;

damageModalEl?.addEventListener("hidden.bs.modal", () => {
  document.querySelectorAll(".modal-backdrop").forEach((node) => node.remove());
  document.body.classList.remove("modal-open");
  document.body.style.removeProperty("padding-right");
});

const resourceAdjustModalEl = el("resourceAdjustModal");
const resourceAdjustModal = resourceAdjustModalEl ? new bootstrap.Modal(resourceAdjustModalEl) : null;

let activeResourceAdjustTarget = null;
let activeResourceAdjustLabel = "";

resourceAdjustModalEl?.addEventListener("hidden.bs.modal", () => {
  document.querySelectorAll(".modal-backdrop").forEach((node) => node.remove());
  document.body.classList.remove("modal-open");
  document.body.style.removeProperty("padding-right");
});

function openResourceAdjustModal(targetId, label) {
  activeResourceAdjustTarget = targetId;
  activeResourceAdjustLabel = label || "Ресурс";

  const title = el("resourceAdjustTitle");
  const input = el("resource_adjust_value");

  if (title) title.textContent = `Изменить: ${activeResourceAdjustLabel}`;
  if (input) input.value = "0";

  resourceAdjustModal?.show();
}

function applyResourceAdjustFromModal() {
  const delta = Number(el("resource_adjust_value")?.value || 0);

  if (!activeResourceAdjustTarget || !Number.isFinite(delta) || delta === 0) {
    showBattleError("Введи корректное значение");
    return;
  }

  quickApplyResource(activeResourceAdjustTarget, delta);
  resourceAdjustModal?.hide();
}

function setBaseResourcesCollapsed(collapsed) {
  const block = el("baseResourcesBlock");
  const btn = el("btnToggleBaseResources");
  if (!block || !btn) return;

  block.classList.toggle("is-collapsed", !!collapsed);
  btn.textContent = collapsed ? "Развернуть" : "Свернуть";
  btn.setAttribute("aria-expanded", String(!collapsed));

  try {
    localStorage.setItem("baseResourcesCollapsed", collapsed ? "1" : "0");
  } catch {}
}

function getBaseResourcesCollapsed() {
  try {
    return localStorage.getItem("baseResourcesCollapsed") === "1";
  } catch {
    return false;
  }
}

function syncBaseResourcesWithCombatMode() {
  const combatBody = el("combatModeBody");
  if (!combatBody) return;

  const combatOpen = !combatBody.classList.contains("d-none");
  const combatCompact = combatBody.classList.contains("is-compact");

  if (combatOpen || combatCompact) {
    setBaseResourcesCollapsed(true);
  }
}

function wireBaseResourcesToggle() {
  const btn = el("btnToggleBaseResources");
  const block = el("baseResourcesBlock");
  if (!btn || !block) return;

  setBaseResourcesCollapsed(getBaseResourcesCollapsed());

  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const next = !block.classList.contains("is-collapsed");
    setBaseResourcesCollapsed(next);
  });
}

async function applyDamageFromModal() {
  const damage = Number(el("damage_value")?.value || 0);

  if (damage <= 0) {
    showBattleError("Введи корректный урон");
    return;
  }

  quickApplyResource("f_hp", -damage);
  damageModal?.hide();
}

function setCombatInnerTab(tabName) {
  const tabs = document.querySelectorAll("[data-combat-inner-tab]");
  const panels = document.querySelectorAll("[data-combat-inner-panel]");

  tabs.forEach((tab) => {
    tab.classList.toggle("active", tab.getAttribute("data-combat-inner-tab") === tabName);
  });

  panels.forEach((panel) => {
    panel.classList.toggle("d-none", panel.getAttribute("data-combat-inner-panel") !== tabName);
  });

  try {
    localStorage.setItem("combatInnerTab", tabName);
  } catch {}

  if (tabName === "group") {
    renderGroupBattlePanel();
  }
}

function getCombatInnerTab() {
  try {
    return localStorage.getItem("combatInnerTab") || "actions";
  } catch {
    return "actions";
  }
}

function wireCombatInnerTabs() {
  const tabs = document.querySelectorAll("[data-combat-inner-tab]");
  if (!tabs.length) return;

  const saved = getCombatInnerTab();
  setCombatInnerTab(saved === "group" && !state.sheet?.character?.campaign_id ? "actions" : saved);

  tabs.forEach((tab) => {
    tab.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const next = tab.getAttribute("data-combat-inner-tab");
      if (!next) return;
      setCombatInnerTab(next);
    });
  });
}

function wireTabSwipe() {
  const content = document.querySelector("main.content");
  const tabsRoot = document.querySelector("#tabs");
  if (!content || !tabsRoot) return;

  let startX = 0;
  let startY = 0;
  let tracking = false;    // gesture in progress, direction not decided yet
  let horizontal = false;  // locked in as our horizontal swipe — browser's
                            // native scroll is actively blocked for the rest
                            // of this gesture via preventDefault()

  const SWIPE_THRESHOLD = 60;
  const DECIDE_THRESHOLD = 12; // px of movement before we commit to a direction
  // ratio, not an absolute px cap — a real thumb swipe rarely stays under a
  // fixed vertical tolerance the whole way, it just needs to stay clearly
  // more horizontal than vertical.
  const DIRECTION_RATIO = 1.4;

  function getVisibleTabs() {
    return Array.from(document.querySelectorAll("#tabs .nav-link"))
      .filter((btn) => !btn.closest("li")?.classList.contains("d-none"))
      .map((btn) => btn.dataset.tab)
      .filter(Boolean);
  }

  function switchTabByOffset(offset) {
    const visibleTabs = getVisibleTabs();
    if (!visibleTabs.length) return;

    const current = getActiveTabKey();
    const currentIndex = visibleTabs.indexOf(current);
    if (currentIndex === -1) return;

    const nextIndex = currentIndex + offset;
    if (nextIndex < 0 || nextIndex >= visibleTabs.length) return;

    tabSwitch(visibleTabs[nextIndex], offset);

    if (navigator.vibrate) {
      navigator.vibrate(20);
    }
  }

  function shouldIgnoreSwipe(target) {
    if (!target) return true;

    return !!target.closest(
      [
        "input",
        "textarea",
        "select",
        "button",
        ".modal",
        ".modal-content",
        ".combat-chip",
        ".combat-quick-row",
        ".combat-inner-tabs",
        "#tabs",
        "#fabMenu",
        "#topbarMenu",
        ".builder-grid",
        ".builder-list",
        ".item-actions",
      ].join(", ")
    );
  }

  // Raw touch events instead of Pointer Events: touch-action alone leaves
  // the browser to guess (based on the first couple of pixels) whether a
  // gesture is a scroll or ours, and it sometimes guesses wrong and hijacks
  // the touch — that's the "works every other time" symptom. This instead
  // waits for real movement, explicitly decides direction ourselves, and
  // once decided horizontal, calls preventDefault() to actively hold the
  // gesture so the browser can no longer take it away mid-swipe.
  content.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1 || shouldIgnoreSwipe(e.target)) {
        tracking = false;
        return;
      }
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      tracking = true;
      horizontal = false;
    },
    { passive: true }
  );

  content.addEventListener(
    "touchmove",
    (e) => {
      if (!tracking) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;

      if (!horizontal) {
        if (Math.abs(dx) < DECIDE_THRESHOLD && Math.abs(dy) < DECIDE_THRESHOLD) return;

        if (Math.abs(dx) > Math.abs(dy) * DIRECTION_RATIO) {
          horizontal = true;
        } else {
          tracking = false; // vertical scroll — leave it to the browser, untouched
          return;
        }
      }

      e.preventDefault();
    },
    { passive: false }
  );

  content.addEventListener("touchend", (e) => {
    if (!tracking) return;
    tracking = false;
    if (!horizontal) return;

    const dx = e.changedTouches[0].clientX - startX;
    if (Math.abs(dx) < SWIPE_THRESHOLD) return;

    if (dx < 0) {
      switchTabByOffset(1);
    } else {
      switchTabByOffset(-1);
    }
  });

  content.addEventListener("touchcancel", () => {
    tracking = false;
    horizontal = false;
  });
}

el("btnFullRestore")?.addEventListener("click", () => {
  const hp = Number(el("f_hp")?.value || 0);
  const mana = Number(el("f_mana")?.value || 0);
  const energy = Number(el("f_energy")?.value || 0);

  const hpMax = Number(el("f_hp_max")?.value || 0);
  const manaMax = Number(el("f_mana_max")?.value || 0);
  const energyMax = Number(el("f_energy_max")?.value || 0);

  el("f_hp").value = String(hpMax);
  el("f_mana").value = String(manaMax);
  el("f_energy").value = String(energyMax);

  el("f_hp").dispatchEvent(new Event("input", { bubbles: true }));
  el("f_mana").dispatchEvent(new Event("input", { bubbles: true }));
  el("f_energy").dispatchEvent(new Event("input", { bubbles: true }));

  if (hpMax > hp) {
    playCombatChipFx(".combat-chip.hp", "is-heal-flash");
    showCombatFloat(".combat-chip.hp", `+${hpMax - hp}`, "heal");
  }

  if (manaMax > mana) {
    playCombatChipFx(".combat-chip.mana", "is-mana-flash");
    showCombatFloat(".combat-chip.mana", `+${manaMax - mana}`, "mana");
  }

  if (energyMax > energy) {
    playCombatChipFx(".combat-chip.energy", "is-energy-flash");
    showCombatFloat(".combat-chip.energy", `+${energyMax - energy}`, "energy");
  }

  appendBattleLog("🛌 Полный отдых: все ресурсы восстановлены");
  updateCombatHudFromSheet();
  scheduleCombatAutosave();
});
