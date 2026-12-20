"use strict";
var SVGNS = "http://www.w3.org/2000/svg";

/* ---------- State ---------- */
var STATE = null;
var KEYS = ["human", "zombie"];
var TABS = ["human", "zombie", "feats", "lb", "account"];
var UI = {
  human: { sel: null, hover: null, search: "", filter: "all", lblMode: "auto", lblBucket: -1, busy: false, armed: false, armT: null },
  zombie: { sel: null, hover: null, search: "", filter: "all", lblMode: "auto", lblBucket: -1, busy: false, armed: false, armT: null }
};
var VIEWS = {
  human: { x: -80, y: -80, w: 1160, h: 1160 },
  zombie: { x: -80, y: -80, w: 1160, h: 1160 }
};
var DRAG = {
  human: { active: false, moved: false, sx: 0, sy: 0, vx: 0, vy: 0, rectW: 1, rectH: 1, pxToSvg: 1, dx: 0, dy: 0, rafId: null, wheelFactor: 1, wheelX: 0, wheelY: 0, wheelRafId: null },
  zombie: { active: false, moved: false, sx: 0, sy: 0, vx: 0, vy: 0, rectW: 1, rectH: 1, pxToSvg: 1, dx: 0, dy: 0, rafId: null, wheelFactor: 1, wheelX: 0, wheelY: 0, wheelRafId: null }
};
/* rAF with CEF1-safe fallback; .call(window,...) avoids illegal invocation. */
var RAF = window.requestAnimationFrame || window.webkitRequestAnimationFrame || null;
var CRAF = window.cancelAnimationFrame || window.webkitCancelAnimationFrame || null;
function raf(fn) {
  if (RAF) return RAF.call(window, fn);
  return setTimeout(fn, 16);
}
function cancelRaf(id) {
  if (CRAF) { CRAF.call(window, id); return; }
  clearTimeout(id);
}
var NODEREFS = { human: {}, zombie: {} };
var EDGEREFS = { human: [], zombie: [] };
var LB_METRIC = "level";
var FEAT_FILTER = "all";
/* Active tab + per-tree dirty flags: the hidden tree is rendered lazily on
   first switch instead of both trees rebuilding on every state refresh. */
var ACTIVE_TAB = "human";
var DIRTY_TREE = { human: true, zombie: true };
var DIRTY_PANEL = { feats: true, lb: true };

var SECTOR_LABELS = {
  human: ["FIREPOWER", "VANGUARD", "ACROBAT", "ARCANIST"],
  zombie: ["JUGGERNAUT", "COLOSSUS", "APEX", "PLAGUE"]
};

var LB_METRICS = [
  ["level", "Level"], ["escapes", "Escapes"], ["infects", "Infects"],
  ["bossKills", "Boss Kills"], ["damage", "Damage"]
];

var CAREER_TILES = [
  ["Escapes", "escapes"], ["Boss Kills", "bossKills"], ["Best Round Infects", "bestRoundInfects"],
  ["Infects", "infects"], ["Kills", "kills"], ["Headshots", "headshots"],
  ["Total Damage", "totalDamage"], ["Materia Casts", "materiaCasts"],
  ["Laser Survivals", "laserSurvivals"], ["Playtime", "__playtime"], ["Map Escapes", "__mapescapes"]
];

/* Triggered abilities only — raw perk IDs never shown to the player.
   Unknown IDs fall back to a prettified name (capFirst, underscores->spaces). */
var PERK_INFO = {
  adrenaline_surge: { name: "Adrenaline Surge", desc: "When your armor absorbs damage, gain +45 move speed for 2.5s (10s cooldown)." },
  blood_rush: { name: "Blood Rush", desc: "When you infect a human, gain +40 move speed and -20% knockback taken for 3.5s." },
  plague_lord: { name: "Plague Lord", desc: "When you infect a human, heal nearby zombies within 220u for 8% max HP." }
};

/* Minimalist stroke glyphs (16x16 box around origin). */
var GLYPHS = {
  dot: "M0,-4 A4,4 0 1 0 0,4 A4,4 0 1 0 0,-4 Z",
  sword: "M-6,6 L5,-5 M2,-6 L6,-2 M-6,2 L-2,6",
  crown: "M-6,5 L-6,-3 L-3,0 L0,-5 L3,0 L6,-3 L6,5 Z",
  wind: "M-6,-2 H1 A2.5,2.5 0 1 0 -1.5,-4.5 M-6,1 H4 A2.5,2.5 0 1 1 1.5,3.5 M-6,4 H-1",
  crystal: "M0,-7 L5,-1 L0,7 L-5,-1 Z M-5,-1 H5 M0,-7 L0,7",
  shield: "M0,-7 L6,-4 L6,1 C6,5 3,7 0,8 C-3,7 -6,5 -6,1 L-6,-4 Z",
  heart: "M0,7 C-7,2 -7,-5 -2,-5 C0,-5 0,-3 0,-3 C0,-3 0,-5 2,-5 C7,-5 7,2 0,7 Z",
  bolt: "M2,-8 L-4,1 L-1,1 L-2,8 L4,-1 L1,-1 Z",
  feather: "M-5,7 C-6,-2 0,-7 7,-7 C7,0 2,6 -5,7 Z M-5,7 L5,-5",
  gem: "M-5,-4 H5 L8,0 L0,8 L-8,0 Z M-8,0 H8 M-5,-4 L0,0 L5,-4 M0,0 L0,8",
  star: "M0,-8 L2.2,-2.6 L8,-2.4 L3.4,1.2 L5,7 L0,3.6 L-5,7 L-3.4,1.2 L-8,-2.4 L-2.2,-2.6 Z",
  anchor: "M0,-7 m-2,0 a2,2 0 1 0 4,0 a2,2 0 1 0 -4,0 M0,-5 V6 M-4,-2 H4 M-6,1 A6,6 0 0 0 6,1",
  bio: "M0,-5.5 A5.5,5.5 0 1 0 0,5.5 A5.5,5.5 0 1 0 0,-5.5 M0,-1.5 A1.5,1.5 0 1 0 0,1.5 A1.5,1.5 0 1 0 0,-1.5",
  claw: "M-5,-6 C-3,-2 -3,2 -5,6 M0,-7 C-1,-2 -1,2 0,7 M5,-6 C3,-2 3,2 5,6"
};

/* ---------- DOM helpers ---------- */
function $(id) { return document.getElementById(id); }
function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
function on(node, ev, fn) { if (node && node.addEventListener) node.addEventListener(ev, fn); }
function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
function setText(node, s) {
  var n = typeof node === "string" ? $(node) : node;
  if (!n) return;
  clear(n);
  n.appendChild(document.createTextNode(String(s)));
}
function el(tag, cls, parent, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (parent) parent.appendChild(n);
  if (text != null) n.appendChild(document.createTextNode(String(text)));
  return n;
}
function svgEl(name, attrs, parent) {
  var n = document.createElementNS(SVGNS, name);
  if (attrs) for (var k in attrs) n.setAttribute(k, attrs[k]);
  if (parent) parent.appendChild(n);
  return n;
}
function ensure(id, tag, cls, parent) {
  var n = $(id);
  if (n) return n;
  n = document.createElement(tag);
  n.id = id;
  if (cls) n.className = cls;
  if (parent) parent.appendChild(n);
  return n;
}
function fmtNum(n) {
  n = Number(n || 0);
  var neg = n < 0;
  var s = String(Math.abs(Math.round(n)));
  s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + s;
}
function capFirst(s) { s = String(s); return s.charAt(0).toUpperCase() + s.slice(1); }
function perkLabel(perkId) {
  var info = PERK_INFO[perkId];
  if (info) return info.name;
  return capFirst(String(perkId).replace(/_/g, " "));
}
function perkFull(perkId) {
  var info = PERK_INFO[perkId];
  if (info) return "Ability: " + info.name + " — " + info.desc;
  return "Ability: " + capFirst(String(perkId).replace(/_/g, " "));
}
function fmtDuration(sec) {
  sec = Math.max(0, Math.round(Number(sec || 0)));
  var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h > 0) return h + "h " + m + "m";
  if (m > 0) return m + "m " + s + "s";
  return s + "s";
}
function unlockedCount() {
  var fs = feats();
  var un = profile().featsUnlocked || [];
  var n = 0;
  for (var i = 0; i < fs.length; i++) {
    var pr = fs[i].progress || featProgress(fs[i].id);
    if (pr.unlocked || un.indexOf(fs[i].id) >= 0) n++;
  }
  return n;
}
function setBadgeText(id, v) {
  var n = $(id);
  if (!n) return;
  var b = null;
  for (var i = 0; i < n.childNodes.length; i++) {
    if (n.childNodes[i].nodeType === 1) { b = n.childNodes[i]; break; }
  }
  if (b) setText(b, v);
  else setText(n, v);
}

/* ---------- i18n (en, es, pt, tr, ro, fr) ---------- */
var LANGS = ["en", "es", "pt", "tr", "ro", "fr"];
var LANG = "en";
var STAT_META_EN = null;

var I18N = {
  en: {
    skipToMain: "Skip to main content", langLabel: "Language", player: "Player", guest: "Guest", lockedPrefix: "Locked: ",
    accountAriaGuest: "Account status: Guest. Open Account tab", accountAriaLocked: "Account status: Locked to {user}. Open Account tab",
    humanSp: "Human SP ", zombieSp: "Zombie SP ", refresh: "Refresh",
    tabHuman: "Human Tree", tabZombie: "Zombie Tree", tabFeats: "Feats & Career", tabLb: "Leaderboard", tabAccount: "Account",
    svgHumanAria: "Human skill tree graph", svgZombieAria: "Zombie skill tree graph",
    searchPh: "Search nodes, stats, perks...", searchClearAria: "Clear search",
    filterAll: "All", filterAllocatable: "Allocatable", filterAllocated: "Allocated", filterKeystone: "Keystones", filterFeat: "Feats",
    filterUnlocked: "Unlocked", filterLocked: "Locked",
    lgHub: "Hub", lgCore: "Core", lgNotable: "Notable", lgKeystone: "Keystone",
    lgAllocated: "Allocated", lgAllocatable: "Allocatable", lgFeatLocked: "Feat-Locked", lgLocked: "Locked",
    zoomInAria: "Zoom in", zoomOutAria: "Zoom out", reset: "Reset",
    labelsPrefix: "Labels: ", lblAuto: "Auto", lblAll: "All", lblMin: "Min", allocatedCount: "{a} / {c} allocated",
    activeBonuses: "Active Tree Bonuses & Keystones", noBonuses: "No bonuses allocated yet.",
    inspectorHint: "Click a node on the tree to inspect it. Double-click or Shift-click to allocate / refund.",
    spCost: "SP cost", levelLabel: "Level", pathLabel: "Path", hopsFromAlloc: "{n} hop(s) from allocated", notConnected: "not connected",
    allocateBtn: "Allocate ({sp} SP)", refundAp: "Refund ({ap} AP)", refundFree: "Refund (Free)",
    respecAp: "Respec ({ap} AP)", respecFree: "Respec (Free)", confirmRespec: "Confirm respec?",
    refundReturns: "Refund returns {sp} SP{tail}", forAp: " for {ap} AP", freeParens: " (free)",
    cannotRefund: "Cannot refund this node", reqNotMet: "Requirements not met", readyToAlloc: "Ready to allocate.",
    careerHighlights: "Career Highlights", bossKillsByPreset: "Boss Kills by Preset", featsHeading: "Feats",
    noFeats: "No feats defined.", unlockedBadge: "UNLOCKED",
    lbHeading: "Leaderboard", colPlayer: "Player", colLevel: "Level", colValue: "Value", you: "You", youTag: " (you)",
    acctSecurity: "Account Security", acctBannerGuest: "Guest profile - register an account to lock it.",
    acctBannerLocked: "This profile is locked to account '{user}'.",
    regHeading: "Register / Lock Account", regBtn: "Register / Lock", loginHeading: "Login to Account", loginBtn: "Login",
    username: "Username", password: "Password", show: "Show", hide: "Hide",
    m_level: "Level", m_escapes: "Escapes", m_infects: "Infects", m_bossKills: "Boss Kills", m_damage: "Damage",
    c_escapes: "Escapes", c_bossKills: "Boss Kills", c_bestRoundInfects: "Best Round Infects",
    c_infects: "Infects", c_kills: "Kills", c_headshots: "Headshots",
    c_totalDamage: "Total Damage", c_materiaCasts: "Materia Casts", c_laserSurvivals: "Laser Survivals",
    c_playtime: "Playtime", c_mapescapes: "Map Escapes"
  },
  es: {
    skipToMain: "Saltar al contenido principal", langLabel: "Idioma", player: "Jugador", guest: "Invitado", lockedPrefix: "Bloqueado: ",
    accountAriaGuest: "Estado de cuenta: Invitado. Abrir pestana Cuenta", accountAriaLocked: "Estado de cuenta: Bloqueada a {user}. Abrir pestana Cuenta",
    humanSp: "SP Humano ", zombieSp: "SP Zombi ", refresh: "Actualizar",
    tabHuman: "Arbol Humano", tabZombie: "Arbol Zombi", tabFeats: "Hazanias y Carrera", tabLb: "Clasificacion", tabAccount: "Cuenta",
    svgHumanAria: "Grafo del arbol de habilidades humano", svgZombieAria: "Grafo del arbol de habilidades zombi",
    searchPh: "Buscar nodos, estadisticas, mejoras...", searchClearAria: "Limpiar busqueda",
    filterAll: "Todos", filterAllocatable: "Disponibles", filterAllocated: "Asignados", filterKeystone: "Clave", filterFeat: "Hazanias",
    filterUnlocked: "Desbloqueadas", filterLocked: "Bloqueadas",
    lgHub: "Centro", lgCore: "Base", lgNotable: "Notable", lgKeystone: "Clave",
    lgAllocated: "Asignado", lgAllocatable: "Disponible", lgFeatLocked: "Por Hazania", lgLocked: "Bloqueado",
    zoomInAria: "Acercar", zoomOutAria: "Alejar", reset: "Restablecer",
    labelsPrefix: "Etiquetas: ", lblAuto: "Auto", lblAll: "Todas", lblMin: "Min", allocatedCount: "{a} / {c} asignados",
    activeBonuses: "Bonificaciones Activas y Clave", noBonuses: "Aun no hay bonificaciones asignadas.",
    inspectorHint: "Haz clic en un nodo para inspeccionarlo. Doble clic o Shift+clic para asignar o reembolsar.",
    spCost: "Costo SP", levelLabel: "Nivel", pathLabel: "Ruta", hopsFromAlloc: "{n} salto(s) desde asignado", notConnected: "no conectado",
    allocateBtn: "Asignar ({sp} SP)", refundAp: "Reembolsar ({ap} AP)", refundFree: "Reembolsar (Gratis)",
    respecAp: "Reiniciar ({ap} AP)", respecFree: "Reiniciar (Gratis)", confirmRespec: "Confirmar reinicio?",
    refundReturns: "Reembolso devuelve {sp} SP{tail}", forAp: " por {ap} AP", freeParens: " (gratis)",
    cannotRefund: "No se puede reembolsar este nodo", reqNotMet: "Requisitos no cumplidos", readyToAlloc: "Listo para asignar.",
    careerHighlights: "Resumen de Carrera", bossKillsByPreset: "Jefes Derrotados por Preset", featsHeading: "Hazanias",
    noFeats: "No hay hazanias definidas.", unlockedBadge: "DESBLOQUEADA",
    lbHeading: "Clasificacion", colPlayer: "Jugador", colLevel: "Nivel", colValue: "Valor", you: "Tu", youTag: " (tu)",
    acctSecurity: "Seguridad de Cuenta", acctBannerGuest: "Perfil de invitado - registra una cuenta para protegerlo.",
    acctBannerLocked: "Este perfil esta vinculado a la cuenta '{user}'.",
    regHeading: "Registrar / Bloquear Cuenta", regBtn: "Registrar / Bloquear", loginHeading: "Iniciar Sesion", loginBtn: "Entrar",
    username: "Usuario", password: "Contrasena", show: "Mostrar", hide: "Ocultar",
    m_level: "Nivel", m_escapes: "Escapes", m_infects: "Infecciones", m_bossKills: "Jefes", m_damage: "Danio",
    c_escapes: "Escapes", c_bossKills: "Jefes", c_bestRoundInfects: "Mejor Ronda Inf.",
    c_infects: "Infecciones", c_kills: "Bajas", c_headshots: "Tiros a Cabeza",
    c_totalDamage: "Danio Total", c_materiaCasts: "Materias Usadas", c_laserSurvivals: "Lasers Esquiv.",
    c_playtime: "Tiempo Jugado", c_mapescapes: "Escapes de Mapa"
  },
  pt: {
    skipToMain: "Pular para o conteudo principal", langLabel: "Idioma", player: "Jogador", guest: "Convidado", lockedPrefix: "Bloqueado: ",
    accountAriaGuest: "Status da conta: Convidado. Abrir aba Conta", accountAriaLocked: "Status da conta: Vinculada a {user}. Abrir aba Conta",
    humanSp: "SP Humano ", zombieSp: "SP Zumbi ", refresh: "Atualizar",
    tabHuman: "Arvore Humana", tabZombie: "Arvore Zumbi", tabFeats: "Feitos e Carreira", tabLb: "Ranking", tabAccount: "Conta",
    svgHumanAria: "Grafo da arvore de habilidades humana", svgZombieAria: "Grafo da arvore de habilidades zumbi",
    searchPh: "Buscar nos, atributos, talentos...", searchClearAria: "Limpar busca",
    filterAll: "Todos", filterAllocatable: "Disponiveis", filterAllocated: "Alocados", filterKeystone: "Chave", filterFeat: "Feitos",
    filterUnlocked: "Desbloqueados", filterLocked: "Bloqueados",
    lgHub: "Centro", lgCore: "Base", lgNotable: "Notavel", lgKeystone: "Chave",
    lgAllocated: "Alocado", lgAllocatable: "Disponivel", lgFeatLocked: "Por Feito", lgLocked: "Bloqueado",
    zoomInAria: "Aproximar", zoomOutAria: "Afastar", reset: "Redefinir",
    labelsPrefix: "Rotulos: ", lblAuto: "Auto", lblAll: "Todos", lblMin: "Min", allocatedCount: "{a} / {c} alocados",
    activeBonuses: "Bonus Ativos e Chaves", noBonuses: "Nenhum bonus alocado ainda.",
    inspectorHint: "Clique em um no para inspecionar. Duplo clique ou Shift+clique para alocar / reembolsar.",
    spCost: "Custo SP", levelLabel: "Nivel", pathLabel: "Rota", hopsFromAlloc: "{n} salto(s) do alocado", notConnected: "desconectado",
    allocateBtn: "Alocar ({sp} SP)", refundAp: "Reembolsar ({ap} AP)", refundFree: "Reembolsar (Gratis)",
    respecAp: "Resetar ({ap} AP)", respecFree: "Resetar (Gratis)", confirmRespec: "Confirmar reset?",
    refundReturns: "Reembolso devolve {sp} SP{tail}", forAp: " por {ap} AP", freeParens: " (gratis)",
    cannotRefund: "Nao pode reembolsar este no", reqNotMet: "Requisitos pendentes", readyToAlloc: "Pronto para alocar.",
    careerHighlights: "Destaques da Carreira", bossKillsByPreset: "Chefes Eliminados por Preset", featsHeading: "Feitos",
    noFeats: "Nenhum feito definido.", unlockedBadge: "DESBLOQUEADO",
    lbHeading: "Ranking", colPlayer: "Jogador", colLevel: "Nivel", colValue: "Valor", you: "Voce", youTag: " (voce)",
    acctSecurity: "Seguranca da Conta", acctBannerGuest: "Perfil convidado - registre uma conta para protege-lo.",
    acctBannerLocked: "Este perfil esta vinculado a conta '{user}'.",
    regHeading: "Registrar / Proteger Conta", regBtn: "Registrar / Proteger", loginHeading: "Entrar na Conta", loginBtn: "Entrar",
    username: "Usuario", password: "Senha", show: "Mostrar", hide: "Ocultar",
    m_level: "Nivel", m_escapes: "Fugas", m_infects: "Infeccoes", m_bossKills: "Chefes", m_damage: "Dano",
    c_escapes: "Fugas", c_bossKills: "Chefes", c_bestRoundInfects: "Melhor Rodada Inf.",
    c_infects: "Infeccoes", c_kills: "Abates", c_headshots: "Headshots",
    c_totalDamage: "Dano Total", c_materiaCasts: "Materias Usadas", c_laserSurvivals: "Lasers Sobrev.",
    c_playtime: "Tempo de Jogo", c_mapescapes: "Fugas de Mapa"
  },
  tr: {
    skipToMain: "Ana icerige gec", langLabel: "Dil", player: "Oyuncu", guest: "Misafir", lockedPrefix: "Kilitli: ",
    accountAriaGuest: "Hesap durumu: Misafir. Hesap sekmesini ac", accountAriaLocked: "Hesap durumu: {user} hesabina kilitli. Hesap sekmesini ac",
    humanSp: "Insan SP ", zombieSp: "Zombi SP ", refresh: "Yenile",
    tabHuman: "Insan Agaci", tabZombie: "Zombi Agaci", tabFeats: "Basarim ve Kariyer", tabLb: "Siralama", tabAccount: "Hesap",
    svgHumanAria: "Insan yetenek agaci grafigi", svgZombieAria: "Zombi yetenek agaci grafigi",
    searchPh: "Dugum, ozellik, yetenek ara...", searchClearAria: "Aramayi temizle",
    filterAll: "Tumu", filterAllocatable: "Acilabilir", filterAllocated: "Acik", filterKeystone: "Kilit Tas", filterFeat: "Basarim",
    filterUnlocked: "Acildi", filterLocked: "Kilitli",
    lgHub: "Merkez", lgCore: "Temel", lgNotable: "Onemli", lgKeystone: "Kilit Tas",
    lgAllocated: "Acik", lgAllocatable: "Acilabilir", lgFeatLocked: "Basarim Kilitli", lgLocked: "Kilitli",
    zoomInAria: "Yakinlastir", zoomOutAria: "Uzaklastir", reset: "Sifirla",
    labelsPrefix: "Etiketler: ", lblAuto: "Oto", lblAll: "Tumu", lblMin: "Az", allocatedCount: "{a} / {c} acik",
    activeBonuses: "Aktif Bonuslar ve Kilit Taslar", noBonuses: "Henuz bonus secilmedi.",
    inspectorHint: "Incelemek icin bir dugume tikla. Acmak veya iade icin cift tikla / Shift+tikla.",
    spCost: "SP maliyeti", levelLabel: "Seviye", pathLabel: "Yol", hopsFromAlloc: "acik dugumden {n} adim", notConnected: "bagli degil",
    allocateBtn: "Ac ({sp} SP)", refundAp: "Iade ({ap} AP)", refundFree: "Iade (Ucretsiz)",
    respecAp: "Sifirla ({ap} AP)", respecFree: "Sifirla (Ucretsiz)", confirmRespec: "Sifirlansin mi?",
    refundReturns: "Iade {sp} SP dondurur{tail}", forAp: " ({ap} AP)", freeParens: " (ucretsiz)",
    cannotRefund: "Bu dugum iade edilemez", reqNotMet: "Gereksinimler karsilanmadi", readyToAlloc: "Acilmaya hazir.",
    careerHighlights: "Kariyer Ozeti", bossKillsByPreset: "Ture Gore Boss Avlari", featsHeading: "Basarimlar",
    noFeats: "Basarim tanimli degil.", unlockedBadge: "ACILDI",
    lbHeading: "Siralama", colPlayer: "Oyuncu", colLevel: "Seviye", colValue: "Deger", you: "Sen", youTag: " (sen)",
    acctSecurity: "Hesap Guvenligi", acctBannerGuest: "Misafir profil - korumak icin hesap kaydet.",
    acctBannerLocked: "Bu profil '{user}' hesabina kilitli.",
    regHeading: "Kayit Ol / Kilitle", regBtn: "Kayit Ol / Kilitle", loginHeading: "Hesaba Giris", loginBtn: "Giris Yap",
    username: "Kullanici adi", password: "Sifre", show: "Goster", hide: "Gizle",
    m_level: "Seviye", m_escapes: "Kacis", m_infects: "Enfeksiyon", m_bossKills: "Boss", m_damage: "Hasar",
    c_escapes: "Kacis", c_bossKills: "Boss", c_bestRoundInfects: "En Iyi Tur Enf.",
    c_infects: "Enfeksiyon", c_kills: "Oldurme", c_headshots: "Kafadan",
    c_totalDamage: "Toplam Hasar", c_materiaCasts: "Materia", c_laserSurvivals: "Lazer Kacis",
    c_playtime: "Sure", c_mapescapes: "Harita Kacis"
  },
  ro: {
    skipToMain: "Sari la continutul principal", langLabel: "Limba", player: "Jucator", guest: "Oaspete", lockedPrefix: "Blocat: ",
    accountAriaGuest: "Stare cont: Oaspete. Deschide fila Cont", accountAriaLocked: "Stare cont: Blocat pe {user}. Deschide fila Cont",
    humanSp: "SP Om ", zombieSp: "SP Zombi ", refresh: "Reincarca",
    tabHuman: "Arbore Om", tabZombie: "Arbore Zombi", tabFeats: "Realizari si Cariera", tabLb: "Clasament", tabAccount: "Cont",
    svgHumanAria: "Graful arborelui uman de abilitati", svgZombieAria: "Graful arborelui zombi de abilitati",
    searchPh: "Cauta noduri, statistici, abilitati...", searchClearAria: "Sterge cautarea",
    filterAll: "Toate", filterAllocatable: "Disponibile", filterAllocated: "Alocate", filterKeystone: "Cheie", filterFeat: "Realizari",
    filterUnlocked: "Deblocate", filterLocked: "Blocate",
    lgHub: "Centru", lgCore: "Baza", lgNotable: "Notabil", lgKeystone: "Cheie",
    lgAllocated: "Alocat", lgAllocatable: "Disponibil", lgFeatLocked: "Blocat Realizare", lgLocked: "Blocat",
    zoomInAria: "Mareste", zoomOutAria: "Micsoreaza", reset: "Reseteaza",
    labelsPrefix: "Etichete: ", lblAuto: "Auto", lblAll: "Toate", lblMin: "Min", allocatedCount: "{a} / {c} alocate",
    activeBonuses: "Bonusuri Active si Cheie", noBonuses: "Niciun bonus alocat inca.",
    inspectorHint: "Apasa pe un nod pentru detalii. Dublu clic sau Shift+clic pentru alocare / rambursare.",
    spCost: "Cost SP", levelLabel: "Nivel", pathLabel: "Traseu", hopsFromAlloc: "{n} pas(i) de la alocat", notConnected: "neconectat",
    allocateBtn: "Aloca ({sp} SP)", refundAp: "Ramburseaza ({ap} AP)", refundFree: "Ramburseaza (Gratis)",
    respecAp: "Reseteaza ({ap} AP)", respecFree: "Reseteaza (Gratis)", confirmRespec: "Confirmi resetarea?",
    refundReturns: "Rambursarea returneaza {sp} SP{tail}", forAp: " pentru {ap} AP", freeParens: " (gratis)",
    cannotRefund: "Nodul nu poate fi rambursat", reqNotMet: "Cerinte neindeplinite", readyToAlloc: "Gata de alocare.",
    careerHighlights: "Repere Cariera", bossKillsByPreset: "Bossi Eliminati pe Preset", featsHeading: "Realizari",
    noFeats: "Nicio realizare definita.", unlockedBadge: "DEBLOCAT",
    lbHeading: "Clasament", colPlayer: "Jucator", colLevel: "Nivel", colValue: "Valoare", you: "Tu", youTag: " (tu)",
    acctSecurity: "Securitate Cont", acctBannerGuest: "Profil oaspete - inregistreaza un cont pentru protectie.",
    acctBannerLocked: "Acest profil este blocat pe contul '{user}'.",
    regHeading: "Inregistreaza / Blocheaza Cont", regBtn: "Inregistreaza / Blocheaza", loginHeading: "Autentificare", loginBtn: "Intra",
    username: "Utilizator", password: "Parola", show: "Arata", hide: "Ascunde",
    m_level: "Nivel", m_escapes: "Evadari", m_infects: "Infectari", m_bossKills: "Bossi", m_damage: "Daune",
    c_escapes: "Evadari", c_bossKills: "Bossi", c_bestRoundInfects: "Record Runda Inf.",
    c_infects: "Infectari", c_kills: "Eliminari", c_headshots: "Headshot-uri",
    c_totalDamage: "Daune Totale", c_materiaCasts: "Materia", c_laserSurvivals: "Lasere Evitate",
    c_playtime: "Timp Jucat", c_mapescapes: "Evadari Harta"
  },
  fr: {
    skipToMain: "Aller au contenu principal", langLabel: "Langue", player: "Joueur", guest: "Invite", lockedPrefix: "Lie : ",
    accountAriaGuest: "Statut du compte : Invite. Ouvrir l'onglet Compte", accountAriaLocked: "Statut du compte : Lie a {user}. Ouvrir l'onglet Compte",
    humanSp: "SP Humain ", zombieSp: "SP Zombie ", refresh: "Actualiser",
    tabHuman: "Arbre Humain", tabZombie: "Arbre Zombie", tabFeats: "Hauts Faits", tabLb: "Classement", tabAccount: "Compte",
    svgHumanAria: "Graphe de l'arbre de competences humain", svgZombieAria: "Graphe de l'arbre de competences zombie",
    searchPh: "Rechercher noeuds, stats, talents...", searchClearAria: "Effacer la recherche",
    filterAll: "Tous", filterAllocatable: "Disponibles", filterAllocated: "Alloues", filterKeystone: "Majeurs", filterFeat: "Hauts Faits",
    filterUnlocked: "Debloques", filterLocked: "Verrouilles",
    lgHub: "Centre", lgCore: "Base", lgNotable: "Notable", lgKeystone: "Majeur",
    lgAllocated: "Alloue", lgAllocatable: "Disponible", lgFeatLocked: "Par Exploit", lgLocked: "Verrouille",
    zoomInAria: "Zoomer", zoomOutAria: "Dezoomer", reset: "Reinit.",
    labelsPrefix: "Noms : ", lblAuto: "Auto", lblAll: "Tous", lblMin: "Min", allocatedCount: "{a} / {c} alloues",
    activeBonuses: "Bonus Actifs et Majeurs", noBonuses: "Aucun bonus alloue.",
    inspectorHint: "Cliquez sur un noeud pour l'inspecter. Double-clic ou Maj+clic pour allouer / rembourser.",
    spCost: "Cout SP", levelLabel: "Niveau", pathLabel: "Chemin", hopsFromAlloc: "{n} saut(s) depuis un noeud alloue", notConnected: "non connecte",
    allocateBtn: "Allouer ({sp} SP)", refundAp: "Rembourser ({ap} AP)", refundFree: "Rembourser (Gratuit)",
    respecAp: "Reinit. ({ap} AP)", respecFree: "Reinit. (Gratuit)", confirmRespec: "Confirmer reinit. ?",
    refundReturns: "Remboursement : +{sp} SP{tail}", forAp: " pour {ap} AP", freeParens: " (gratuit)",
    cannotRefund: "Impossible de rembourser ce noeud", reqNotMet: "Conditions non remplies", readyToAlloc: "Pret a allouer.",
    careerHighlights: "Faits de Carriere", bossKillsByPreset: "Boss Vaincus par Type", featsHeading: "Hauts Faits",
    noFeats: "Aucun haut fait defini.", unlockedBadge: "DEBLOQUE",
    lbHeading: "Classement", colPlayer: "Joueur", colLevel: "Niveau", colValue: "Valeur", you: "Vous", youTag: " (vous)",
    acctSecurity: "Securite du Compte", acctBannerGuest: "Profil invite - enregistrez un compte pour le proteger.",
    acctBannerLocked: "Ce profil est lie au compte '{user}'.",
    regHeading: "Creer / Lier un Compte", regBtn: "Creer / Lier", loginHeading: "Connexion", loginBtn: "Connexion",
    username: "Identifiant", password: "Mot de passe", show: "Afficher", hide: "Masquer",
    m_level: "Niveau", m_escapes: "Evasions", m_infects: "Infections", m_bossKills: "Boss", m_damage: "Degats",
    c_escapes: "Evasions", c_bossKills: "Boss", c_bestRoundInfects: "Record Manche Inf.",
    c_infects: "Infections", c_kills: "Eliminations", c_headshots: "Tirs Tete",
    c_totalDamage: "Degats Totaux", c_materiaCasts: "Materias", c_laserSurvivals: "Lasers Esquives",
    c_playtime: "Temps de Jeu", c_mapescapes: "Evasions Carte"
  }
};

var STAT_LABELS_I18N = {
  es: {
    dmg_mult: "Danio de Arma", boss_dmg: "Danio a Jefe", kb_dealt: "Empuje Infligido",
    materia_cd_red: "Reduccion CD Materia", dmg_taken: "Danio Recibido", max_hp: "Salud Maxima",
    spawn_armor: "Armadura Inicial", speed: "Velocidad", gravity: "Gravedad",
    ap_mult: "Ganancia de AP", xp_mult: "Ganancia de XP", hp_mult: "Salud Maxima",
    kb_taken: "Empuje Recibido", regen_hps: "Regeneracion de Salud", armor_shred: "Perforacion Armadura"
  },
  pt: {
    dmg_mult: "Dano de Arma", boss_dmg: "Dano em Chefe", kb_dealt: "Repulsao Causada",
    materia_cd_red: "Reducao Recarga Materia", dmg_taken: "Dano Recebido", max_hp: "Vida Maxima",
    spawn_armor: "Colete Inicial", speed: "Velocidade", gravity: "Gravidade",
    ap_mult: "Ganho de AP", xp_mult: "Ganho de XP", hp_mult: "Vida Maxima",
    kb_taken: "Repulsao Recebida", regen_hps: "Regeneracao de Vida", armor_shred: "Quebra de Colete"
  },
  tr: {
    dmg_mult: "Silah Hasari", boss_dmg: "Boss Hasari", kb_dealt: "Geri Itme",
    materia_cd_red: "Materia Bekleme Azaltma", dmg_taken: "Alinan Hasar", max_hp: "Maks. Can",
    spawn_armor: "Baslangic Zirhi", speed: "Hareket Hizi", gravity: "Yercekimi",
    ap_mult: "AP Kazanci", xp_mult: "XP Kazanci", hp_mult: "Maks. Can",
    kb_taken: "Alinan Itme", regen_hps: "Can Yenileme", armor_shred: "Zirh Delme"
  },
  ro: {
    dmg_mult: "Daune Arma", boss_dmg: "Daune Boss", kb_dealt: "Respingere Oferita",
    materia_cd_red: "Reducere CD Materia", dmg_taken: "Daune Primite", max_hp: "Viata Maxima",
    spawn_armor: "Armura Initiala", speed: "Viteza", gravity: "Gravitatie",
    ap_mult: "Castig AP", xp_mult: "Castig XP", hp_mult: "Viata Maxima",
    kb_taken: "Respingere Primita", regen_hps: "Regenerare Viata", armor_shred: "Distrugere Armura"
  },
  fr: {
    dmg_mult: "Degats d'Arme", boss_dmg: "Degats Boss", kb_dealt: "Recul Inflige",
    materia_cd_red: "Recharge Materia", dmg_taken: "Degats Subis", max_hp: "Sante Max",
    spawn_armor: "Armure Initiale", speed: "Vitesse", gravity: "Gravite",
    ap_mult: "Gain AP", xp_mult: "Gain XP", hp_mult: "Sante Max",
    kb_taken: "Recul Subi", regen_hps: "Regeneration PV", armor_shred: "Brise-Armure"
  }
};

function i18n(key, vars) {
  var dict = I18N[LANG] || I18N.en;
  var s = has(dict, key) ? dict[key] : (has(I18N.en, key) ? I18N.en[key] : key);
  if (vars) {
    for (var k in vars) if (has(vars, k)) s = s.replace("{" + k + "}", String(vars[k]));
  }
  return s;
}

function isSupportedLang(code) {
  for (var i = 0; i < LANGS.length; i++) if (LANGS[i] === code) return true;
  return false;
}

function detectLang() {
  var q = String(window.location.search || "");
  var m = /[?&]lang=([a-zA-Z]{2})(?:&|$)/.exec(q);
  if (m) {
    var qCode = m[1].toLowerCase();
    if (isSupportedLang(qCode)) {
      try { if (window.localStorage) window.localStorage.setItem("reze_rpg_lang", qCode); } catch (e) {}
      return qCode;
    }
  }
  try {
    if (window.localStorage) {
      var saved = String(window.localStorage.getItem("reze_rpg_lang") || "").toLowerCase();
      if (isSupportedLang(saved)) return saved;
    }
  } catch (e) {}
  return "en";
}

function applyLangDom() {
  document.documentElement.lang = LANG;
  var sel = $("lang-select");
  if (sel) sel.value = LANG;
  if (window.STAT_META) {
    if (!STAT_META_EN) {
      STAT_META_EN = {};
      for (var sk in window.STAT_META) if (has(window.STAT_META, sk)) STAT_META_EN[sk] = window.STAT_META[sk].label;
    }
    var map = STAT_LABELS_I18N[LANG] || null;
    for (var mk in STAT_META_EN) {
      if (!has(STAT_META_EN, mk) || !window.STAT_META[mk]) continue;
      window.STAT_META[mk].label = (map && has(map, mk)) ? map[mk] : STAT_META_EN[mk];
    }
  }
  var all = document.getElementsByTagName("*");
  for (var i = 0; i < all.length; i++) {
    var node = all[i];
    var ik = node.getAttribute("data-i18n");
    if (ik) setText(node, i18n(ik));
    var pk = node.getAttribute("data-i18n-placeholder");
    if (pk) node.setAttribute("placeholder", i18n(pk));
    var ak = node.getAttribute("data-i18n-aria-label");
    if (ak) node.setAttribute("aria-label", i18n(ak));
  }
  for (var k = 0; k < KEYS.length; k++) {
    var kk = KEYS[k];
    var lb = $("lbl-" + kk);
    if (lb) {
      var mkKey = UI[kk].lblMode === "all" ? "lblAll" : (UI[kk].lblMode === "min" ? "lblMin" : "lblAuto");
      setText(lb, i18n("labelsPrefix") + i18n(mkKey));
    }
  }
  var toggles = document.getElementsByClassName ? document.getElementsByClassName("pw-toggle") : [];
  for (var p = 0; p < toggles.length; p++) {
    var pressed = toggles[p].getAttribute("aria-pressed") === "true";
    setText(toggles[p], pressed ? i18n("hide") : i18n("show"));
  }
}

function setLang(code) {
  code = String(code || "en").toLowerCase();
  if (!isSupportedLang(code)) code = "en";
  LANG = code;
  try { if (window.localStorage) window.localStorage.setItem("reze_rpg_lang", code); } catch (e) {}
  applyLangDom();
  if (STATE) {
    renderAll();
  }
}

/* ---------- HTTP ---------- */
