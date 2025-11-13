'use strict';
/**
 * fiture.js (MERGED)
 * ------------------------------------------------------------
 * Menggabungkan fitur lama (panel/reseller/admin/vps/domain) dengan
 * fitur baru: Downloader (TikTok, GitHub, MediaFire), Search Song (YouTube MP3),
 * dan Brat sticker. Plus autocomplete slash-command.
 * ------------------------------------------------------------
 */
const fs = require('fs');
const os = require('os');
const dayjs = require('dayjs');
const config = require('./config');

const {
  ucapan,
  runtime,
  tanggal,
  capital,
  escapeHTML,
  parseUserInput,
  resourceMap,
  createPteroUser,
  getEggStartup,
  createPteroServer,
  listPteroServers,
  getPteroServerById,
  deletePteroServerById,
  listPteroUsers,
  deletePteroUserById,
  createSSHConnection,
  sshExecCommand,
  createCloudflareARecord,
  getRandom,
  mediafire
} = require('./function');

// Downloader modules (kompatibel dengan permintaan)
const tiktok = require('./source/tiktok.js');
const youtube = require('./source/youtube.js');
const { generateBrat, CONFIG: BRAT_CONFIG } = require('./source/brat.js');

// yt-search (lazy require agar bot tidak crash jika belum di-install)
let Yts = null;
try { Yts = require('yt-search'); } catch (e) { Yts = null; }

const {
  loadDB,
  saveDB,
  isOwner,
  isAdmin,
  isReseller,
  addReseller,
  unauthorizedMessage
} = require('./database');

/* =========================
   Helpers & Menu Builders
   ========================= */
const PENDING = new Map(); // userId -> {type,data,replyTo,expiresAt}

function sizeToKey(cmd) {
  const key = cmd.toLowerCase();
  if (resourceMap[key]) return key;
  if (key === 'unli') return 'unlimited';
  return null;
}

function toSizeString(v, suffix = 'MB') {
  if (v === 0) return 'Unlimited';
  if (v >= 1024) return `${(v / 1024).toFixed(1)} GB';
  return `${v} ${suffix}`;
}

function ensureAuthorized(ctx) {
  const id = ctx.from?.id;
  if (isOwner(id) || isAdmin(id) || isReseller(id)) return true;
  ctx.reply(unauthorizedMessage).catch(() => {});
  return false;
}

function ensureOwnerOnly(ctx) {
  if (!isOwner(ctx.from?.id)) {
    ctx.reply('❌ ᴋʜᴜꜱᴜꜱ ᴏᴡɴᴇʀ!').catch(() => {});
    return false;
  }
  return true;
}

function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

function mainMenuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '🧩 Panel Servers', callback_data: 'menu:panel' },
        { text: '🛡 Admin Panel', callback_data: 'menu:admin' }
      ],
      [
        { text: '🤝 Reseller DB', callback_data: 'menu:reseller' },
        { text: '🗄 VPS & Domain', callback_data: 'menu:vps' }
      ],
      // Tambahan baris menu baru
      [
        { text: '⬇️ Downloader', callback_data: 'menu:downloader' }
      ],
      [
        { text: '🔎 Search Song', callback_data: 'menu:searchsong' },
        { text: '🟢 Brat', callback_data: 'menu:brat' }
      ],
      [{ text: '📊 Status / Ping', callback_data: 'action:ping' }],
      [
        { text: 'Contact Owner', url: config.LINK_OWNER_TME },
        { text: 'Channel', url: config.LINK_CHANNEL_TME }
      ]
    ]
  };
}

function panelSubmenuKeyboard() {
  const sizeButtons = ['1gb','2gb','3gb','4gb','5gb','6gb','7gb','8gb','9gb','10gb','unli'].map(s => ({
    text: s.toUpperCase(), callback_data: `create:${s === 'unli' ? 'unlimited' : s}`
  }));
  const grid = chunk(sizeButtons, 3);
  return {
    inline_keyboard: [
      ...grid,
      [{ text: '📃 List Server', callback_data: 'panel:list' }, { text: '🗑 Hapus Server', callback_data: 'panel:del' }],
      [{ text: '⬅️ Kembali', callback_data: 'menu:home' }]
    ]
  };
}

function adminSubmenuKeyboard() {
  return {
    inline_keyboard: [
      [{ text: '👑 Buat Admin', callback_data: 'admin:create' }],
      [{ text: '📃 List Admin', callback_data: 'admin:list' }, { text: '🗑 Hapus Admin', callback_data: 'admin:del' }],
      [{ text: '⬅️ Kembali', callback_data: 'menu:home' }]
    ]
  };
}

function resellerSubmenuKeyboard() {
  return {
    inline_keyboard: [
      [{ text: '➕ Tambah Reseller', callback_data: 'reseller:add' }, { text: '➖ Hapus Reseller', callback_data: 'reseller:del' }],
      [{ text: '📃 List Reseller', callback_data: 'reseller:list' }],
      [{ text: '⬅️ Kembali', callback_data: 'menu:home' }]
    ]
  };
}

function vpsSubmenuKeyboard() {
  return {
    inline_keyboard: [
      [{ text: '🎨 Install Tema Kay', callback_data: 'vps:temakay' }],
      [{ text: '🛠 Install Panel', callback_data: 'vps:panel' }],
      [{ text: '🚀 Start/Config Wings', callback_data: 'vps:wings' }],
      [{ text: '🌐 Buat Subdomain', callback_data: 'vps:domain' }],
      [{ text: '⬅️ Kembali', callback_data: 'menu:home' }]
    ]
  };
}

function startText(ctx) {
  const name = ctx.from?.username ? `@${escapeHTML(ctx.from.username)}` : `${escapeHTML(ctx.from.first_name || 'Pengguna')}`;
  return (
`<b>Haii ${name} 👋</b>
Selamat <b>${ucapan()}</b>

<b># Informasi Bot</b>
• Botmode: <b>Public</b>
• Runtime: <b>${runtime(process.uptime())}</b>
• Developer: @${escapeHTML(config.OWNER_USERNAME)}

<b>Pilih menu di bawah ini untuk menggunakan fitur tanpa mengetik perintah.</b>`
  );
}

/* =========================
   Safe edit helper (caption/text)
   ========================= */
async function safeEdit(ctx, html, reply_markup) {
  try {
    await ctx.editMessageCaption(html, { parse_mode: 'HTML', reply_markup });
    return true;
  } catch {}
  try {
    await ctx.editMessageText(html, { parse_mode: 'HTML', reply_markup });
    return true;
  } catch {}
  await ctx.reply(html, { parse_mode: 'HTML', reply_markup });
  return false;
}

/* =========================
   Ping (Status) Text
   ========================= */
function buildPingText() {
  const ubuntuAscii =
"                    -`\n" +
"                  .o+`\n" +
"                 `ooo/\n" +
"                `+oooo:\n" +
"               `+oooooo:\n" +
"               -+oooooo+:\n" +
"             `/:-:++oooo+:\n" +
"            `/++++/+++++++:\n" +
"           `/++++++++++++++:\n" +
"          `/+++ooooooooooooo/`\n" +
"         ./ooosssso++osssssso+`\n" +
"        .oossssso-````/ossssss+`\n" +
"       -osssssso.      :ssssssso.\n" +
"      :osssssss/        osssso+++.\n" +
"     /ossssssss/        +ssssooo/-\n" +
"   `/ossssso+/:-        -:/+osssso+-\n" +
"  `+sso+:-`                 `.-/+oso:\n" +
" `++:.                           `-/+/\n" +
" .`                                 `,";

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const usedPct = ((usedMem / totalMem) * 100).toFixed(1);
  const formatBytes = (bytes) => {
    const units = ['B','KB','MB','GB','TB'];
    let i = 0; let val = bytes;
    while (val >= 1024 && i < units.length - 1) { val /= 1024; i++; }
    return `${val.toFixed(i ? 1 : 0)} ${units[i]}`;
  };
  const loads = os.loadavg().map(n => n.toFixed(2)).join(' / ');
  const cpuInfo = os.cpus();
  const cpuModel = cpuInfo && cpuInfo[0] ? cpuInfo[0].model : 'Unknown CPU';
  const cpuCores = cpuInfo ? cpuInfo.length : 0;
  const botMem = process.memoryUsage();
  const nowLocal = new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' });

  const text = [
    `<blockquote><pre><code>${ubuntuAscii}</code></pre></blockquote>`,
    `<b>🖥️ VPS INFORMATION</b>`,
    `• <b>OS</b>        : <b>${escapeHTML(os.type())} ${escapeHTML(os.release())}</b>`,
    `• <b>Platform</b>  : <b>${escapeHTML(os.platform())}</b>`,
    `• <b>CPU</b>       : <b>${escapeHTML(cpuModel)} (${cpuCores} cores)</b>`,
    `• <b>Load Avg</b>  : <b>${loads}</b>`,
    `• <b>Uptime</b>    : <b>${runtime(os.uptime())}</b>`,
    `• <b>RAM</b>       : <b>${formatBytes(usedMem)} / ${formatBytes(totalMem)} (${usedPct}%)</b>`,
    '',
    `<b>🤖 Bot</b>`,
    `• <b>Uptime</b>    : <b>${runtime(process.uptime())}</b>`,
    `• <b>Node</b>      : <b>${process.version}</b>`,
    `• <b>Mem (rss)</b> : <b>${formatBytes(botMem.rss)}</b>`,
    '',
    `<i>${escapeHTML(nowLocal)} WIB</i>`
  ].join('\n');

  return { text, parse_mode: 'HTML' };
}

/* =========================
   Core Actions (reusable)
   ========================= */
async function handleCreateServer(ctx, sizeKey, argTextOverride) {
  if (!ensureAuthorized(ctx)) return;
  const text = (ctx.message?.text || '').trim();
  const args = (argTextOverride !== undefined && argTextOverride !== null)
    ? String(argTextOverride)
    : text.split(' ').slice(1).join(' ');
  const { username, id: targetId } = parseUserInput(args, ctx);
  const uname = String(username || `user${ctx.from.id}`).replace(/\s+/g, '').toLowerCase();
  const pass = `${uname}001`;
  const email = `${uname}@gmail.com`;
  const firstName = `${capital(uname)} Server`;
  const lastName = `Server`;
  const size = resourceMap[sizeKey];

  try {
    const user = await createPteroUser({
      username: uname, email, firstName, lastName, password: pass, rootAdmin: false
    });

    const { startup } = await getEggStartup({ nestId: global.nestid, eggId: global.egg });

    const serverName = `${uname}-server`;
    const server = await createPteroServer({
      userId: user.id,
      name: serverName,
      ram: size.ram,
      disk: size.disk,
      cpu: size.cpu,
      loc: global.loc,
      egg: global.egg,
      startup,
      dockerImage: 'ghcr.io/parkervcp/yolks:nodejs_20'
    });

    const limits = server.limits || {};
    const info = [
      `Server ID   : ${server.id}`,
      `Username    : <code>${escapeHTML(uname)}</code>`,
      `Password    : <code>${escapeHTML(pass)}</code>`,
      `Aktivasi    : ${tanggal(Date.now())}`,
      `RAM         : ${toSizeString(limits.memory || size.ram)}`,
      `Disk        : ${toSizeString(limits.disk || size.disk)}`,
      `CPU         : ${limits.cpu ? limits.cpu + '%' : 'Unlimited'}`,
      `Panel       : ${global.domain}`
    ].join('\n');

    const keyboard = {
      inline_keyboard: [
        [{ text: 'Open Panel', url: global.domain }],
        [{ text: 'Contact Owner', url: config.LINK_OWNER_TME }]
      ]
    };

    const message = `✅ <b>Server Berhasil Dibuat</b>\n\n${info}`;
    let sent = false;
    if (targetId) {
      try {
        await ctx.telegram.sendMessage(targetId, message, { parse_mode: 'HTML', reply_markup: keyboard });
        sent = true;
      } catch {
        sent = false;
      }
    }
    if (!sent) {
      await ctx.reply(message, { parse_mode: 'HTML', reply_markup: keyboard });
    }
  } catch (e) {
    await ctx.reply(`❌ Gagal membuat server: ${e.message}`);
  }
}

function setPending(ctx, rec) {
  PENDING.set(ctx.from.id, { ...rec, expiresAt: Date.now() + 5 * 60 * 1000 });
}

function getPending(ctx) {
  const p = PENDING.get(ctx.from.id);
  if (!p) return null;
  if (Date.now() > p.expiresAt) { PENDING.delete(ctx.from.id); return null; }
  return p;
}

async function listPanel(ctx) {
  if (!ensureAuthorized(ctx)) return;
  try {
    const servers = await listPteroServers();
    if (!servers.length) return ctx.reply('Tidak ada server.');
    const lines = servers.map(s => {
      const mem = toSizeString(s.limits?.memory ?? 0);
      const dsk = toSizeString(s.limits?.disk ?? 0);
      const cpu = s.limits?.cpu ? `${s.limits.cpu}%` : 'Unlimited';
      const created = s.created_at ? dayjs(s.created_at).format('YYYY-MM-DD') : '-';
      return `#${s.id} • ${s.name}\nRAM: ${mem} | Disk: ${dsk} | CPU: ${cpu} | Created: ${created}`;
    }).join('\n\n');
    await ctx.reply(lines);
  } catch (e) {
    await ctx.reply(`Gagal mengambil list server: ${e.message}`);
  }
}

async function showDelPanelPage(ctx, page = 1, preferReply = false) {
  const servers = await listPteroServers();
  const perPage = 10;
  const totalPages = Math.max(1, Math.ceil(servers.length / perPage));
  const p = Math.min(Math.max(1, page), totalPages);
  const start = (p - 1) * perPage;
  const slice = servers.slice(start, start + perPage);

  const keyboard = slice.map(s => ([
    { text: `Hapus: ${s.name} (ID:${s.id})`, callback_data: `delpanel_response ${s.id}` }
  ]));
  const nav = [];
  if (p > 1) nav.push({ text: '⬅️ Prev', callback_data: `delpanel_page ${p - 1}` });
  if (p < totalPages) nav.push({ text: 'Next ➡️', callback_data: `delpanel_page ${p + 1}` });
  if (nav.length) keyboard.push(nav);

  const caption = `Pilih server yang akan dihapus (halaman ${p}/${totalPages}).`;
  const shouldEdit = (ctx.updateType === 'callback_query') && !preferReply;
  if (shouldEdit) {
    return safeEdit(ctx, caption, { inline_keyboard: keyboard });
  }
  return ctx.reply(caption, { reply_markup: { inline_keyboard: keyboard } });
}

/* ===== Admin helpers ===== */
async function createAdminFromArgs(ctx, argText) {
  if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
  const { username } = parseUserInput(argText, ctx);
  const uname = String(username || `admin${ctx.from.id}`).replace(/\s+/g, '').toLowerCase();
  const pass = `${uname}001`;
  const email = `${uname}@gmail.com`;
  const firstName = `${capital(uname)} Admin`;
  const lastName = `Panel`;

  try {
    const user = await createPteroUser({
      username: uname, email, firstName, lastName, password: pass, rootAdmin: true
    });

    const info = [
      `Admin ID    : ${user.id}`,
      `Username    : <code>${escapeHTML(uname)}</code>`,
      `Password    : <code>${escapeHTML(pass)}</code>`,
      `Dibuat      : ${tanggal(Date.now())}`,
      `Panel       : ${global.domain}`
    ].join('\n');

    const keyboard = {
      inline_keyboard: [
        [{ text: 'Open Panel', url: global.domain }],
        [{ text: 'Contact Owner', url: config.LINK_OWNER_TME }]
      ]
    };

    const message = `✅ <b>Admin Berhasil Dibuat</b>\n\n${info}`;
    await ctx.reply(message, { parse_mode: 'HTML', reply_markup: keyboard });
  } catch (e) {
    await ctx.reply(`❌ Gagal membuat admin: ${e.message}`);
  }
}

async function listAdmins(ctx) {
  if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
  try {
    const users = (await listPteroUsers()).filter(u => !!u.root_admin);
    if (!users.length) return ctx.reply('Tidak ada admin panel.');
    const text = users.map(u => {
      const created = u.created_at ? dayjs(u.created_at).format('YYYY-MM-DD') : '-';
      return `#${u.id} • ${u.username} • Created: ${created}`;
    }).join('\n');
    await ctx.reply(text);
  } catch (e) {
    await ctx.reply(`❌ Gagal list admin: ${e.message}`);
  }
}

/* ===== VPS/Domain helpers (reused by buttons & commands) ===== */
async function installTemaKay(ctx, args) {
  if (!ensureOwnerOnly(ctx)) return;
  if (!args || !args.includes(',')) {
    return ctx.reply('❌ Format salah!\nContoh:\n<code>/installtemakay IpVps,PwVps</code>', { parse_mode: 'HTML' });
  }
  const [ipvps, passwd] = args.split(',').map(s => s.trim());
  if (!ipvps || !passwd) {
    return ctx.reply('❌ Format salah!\nContoh:\n<code>/installtemakay IpVps,PwVps</code>', { parse_mode: 'HTML' });
  }

  const connSettings = { host: ipvps, port: 22, username: 'root', password: passwd };
  const command = 'bash <(curl -s https://raw.githubusercontent.com/Rachel-250/kay-theme/main/installkay.sh)';

  try {
    const ssh = await createSSHConnection(connSettings);
    await ctx.reply('⏳ Sedang memasang tema Kay di panel Pterodactyl...\nTunggu sekitar 1–10 menit ya ⌛');
    await sshExecCommand({
      conn: ssh,
      command,
      onData: (d) => process.stdout.write(d),
      onStderr: (e) => process.stderr.write(e)
    });
    ssh.end();
    await ctx.replyWithPhoto('https://files.catbox.moe/nqabow.jpg', {
      caption: '✅ Tema Kay berhasil diinstal 🎨\nBackground panel sudah diganti!',
      parse_mode: 'HTML'
    }).catch(async () => {
      await ctx.reply('✅ Tema Kay berhasil diinstal 🎨\nBackground panel sudah diganti!');
    });
  } catch (e) {
    await ctx.reply('❌ IP atau password salah atau tidak bisa dihubungi.');
  }
}

async function installPanel(ctx, text) {
  if (!ensureOwnerOnly(ctx)) return;
  const cmd = '/installpanel';
  if (!text) return ctx.reply(`Format Salah!\n\nContoh penggunaan:\n<code>${cmd}</code> ipvps|pwvps|panel.com|node.com|ramserver[|port]`, { parse_mode: 'HTML' });
  const vii = text.split('|').map(s => s.trim());
  if (vii.length < 5) return ctx.reply(`Format Salah!\n\nContoh penggunaan:\n<code>${cmd}</code> ipvps|pwvps|panel.com|node.com|ramserver[|port]`, { parse_mode: 'HTML' });

  const connSettings = {
    host: vii[0],
    port: vii[5] ? parseInt(vii[5]) : 22,
    username: 'root',
    password: vii[1]
  };
  const domainpanel = vii[2];
  const domainnode = vii[3];
  const ramserver = vii[4];
  const passwordPanel = 'admin001';

  const startMsg = `🛠️ Proses instalasi panel sedang berjalan 🚀

📡 IP Address: ${connSettings.host}
🌐 Domain Panel: ${domainpanel}

⏳ Mohon tunggu sekitar 1–8 menit.`;
  await ctx.reply(startMsg);

  try {
    const ssh = await createSSHConnection(connSettings);

    await sshExecCommand({
      conn: ssh,
      command: 'bash <(curl -s https://pterodactyl-installer.se)',
      onData: (str, stream) => {
        if (str.includes('Input 0-6')) stream.write('1\n');
        if (str.includes('(y/N)')) stream.write('y\n');
        if (str.includes('Enter the panel address')) stream.write(`${domainpanel}\n`);
        if (str.includes('Database host username')) stream.write('admin\n');
        if (str.includes('Database host password')) stream.write('admin\n');
      }
    });

    await sshExecCommand({
      conn: ssh,
      command: 'bash <(curl -s https://raw.githubusercontent.com/SkyzoOffc/Pterodactyl-Theme-Autoinstaller/main/createnode.sh)',
      onData: (str, stream) => {
        if (str.includes('Masukkan nama lokasi:')) stream.write('Singapore\n');
        if (str.includes('Masukkan deskripsi lokasi:')) stream.write('Node By Skyzo\n');
        if (str.includes('Masukkan domain:')) stream.write(`${domainnode}\n`);
        if (str.includes('Masukkan nama node:')) stream.write('Skyzopedia\n');
        if (str.includes('Masukkan RAM')) stream.write(`${ramserver}\n');
        if (str.includes('Masukkan jumlah maksimum disk space')) stream.write(`${ramserver}\n');
        if (str.includes('Masukkan Locid:')) stream.write('1\n');
      }
    });

    ssh.end();
    const teks = `
<b>✅ Install Panel Berhasil!</b>

<b>📦 Detail Akun Panel Kamu:</b>
👤 <b>Username:</b> <code>admin</code>
🔐 <b>Password:</b> <code>${escapeHTML(passwordPanel)}</code>
🌐 <a href="${escapeHTML(domainpanel)}">${escapeHTML(domainpanel)}</a>

<b>⚙️ Silakan atur allocation & ambil token node</b> pada node yang sudah dibuat oleh bot.

<b>🚀 Cara menjalankan wings:</b>
<code>/startwings</code> ipvps|pwvps|tokennode
`;
    await ctx.reply(teks, { parse_mode: 'HTML' });
  } catch (err) {
    await ctx.reply(`Gagal terhubung atau eksekusi di VPS: ${err.message}`);
  }
}

async function startOrConfigureWings(ctx, text) {
  if (!ensureOwnerOnly(ctx)) return;
  const cmd = ctx.message?.text?.split(' ')?.[0] || '/startwings';
  if (!text || !text.includes('|')) {
    return ctx.reply(`Format Salah!\n\nContoh penggunaan:\n<code>${cmd}</code> ipvps|pwvps|token`, { parse_mode: 'HTML' });
  }
  const [ipvps, passwd, token] = text.split('|').map(x => x.trim());
  try {
    const ssh = await createSSHConnection({ host: ipvps, port: 22, username: 'root', password: passwd });
    await sshExecCommand({
      conn: ssh,
      command: `${token} && systemctl start wings`,
      onData: (d) => process.stdout.write(d),
      onStderr: (e) => process.stderr.write(e)
    });
    ssh.end();
    await ctx.reply('✅ Wings node Pterodactyl berhasil dijalankan!');
  } catch (err) {
    await ctx.reply('Gagal terhubung ke VPS: IP atau password salah.');
  }
}

async function domainHandlerFn(ctx, text) {
  if (!ensureOwnerOnly(ctx)) return;
  const domKeys = global.subdomain ? Object.keys(global.subdomain) : [];
  if (!text) {
    if (domKeys.length === 0) {
      return ctx.reply('⚠️ Tidak ada domain yang tersedia! Harap konfigurasi <code>global.subdomain</code>.', { parse_mode: 'HTML' });
    }
    let teks = '🌐 Daftar Domain Tersedia:\n\n';
    domKeys.forEach((d, i) => { teks += `${i + 1}. ${d}\n`; });
    teks += `\nCara membuat subdomain:\n<code>/domain [nomor] hostname|ipvps</code>`;
    return ctx.reply(teks, { parse_mode: 'HTML' });
  }

  const parts = text.split(' ');
  const domainNumber = parts[0];
  const hostAndIpText = parts.slice(1).join(' ').trim();
  const domainIndex = Number(domainNumber) - 1;

  if (isNaN(domainIndex) || domainIndex < 0 || domainIndex >= domKeys.length) {
    return ctx.reply(`Domain tidak ditemukan! Masukkan nomor domain yang valid.\n\nContoh: <code>/domain 1 panel|1.2.3.4</code>`, { parse_mode: 'HTML' });
  }

  const tld = domKeys[domainIndex];
  if (!hostAndIpText || !hostAndIpText.includes('|')) {
    return ctx.reply('⚠️ Hostname / IP tidak valid!\nContoh: <code>1 panel|1.2.3.4</code>', { parse_mode: 'HTML' });
  }
  const [host, ip] = hostAndIpText.split('|').map(s => s.trim());
  const ipRegex = /^(\d{1,3}\.){3}\d{1,3}$/;
  if (!host || !ip || !ipRegex.test(ip)) {
    return ctx.reply('⚠️ Format IP Address tidak valid!', { parse_mode: 'HTML' });
  }

  await ctx.reply('⏳ Memproses pembuatan Subdomain (Panel & Node)...');
  const tldConfig = global.subdomain[tld];
  const nodeSub = `node-${getRandom(5).toLowerCase()}`;

  const make = async (sub) => {
    const res = await createCloudflareARecord({
      zoneId: tldConfig.zone,
      apiToken: tldConfig.apitoken,
      name: `${sub}.${tld}`.replace(/[^a-z0-9.-]/gi, ''),
      ip: ip.replace(/[^0-9.]/gi, ''),
      proxied: false,
      ttl: 3600
    });
    if (!res.success) throw new Error(res.error || 'Gagal membuat subdomain.');
    return res.name;
  };

  try {
    const panelName = await make(host.toLowerCase());
    const nodeName = await make(nodeSub);
    const teks = `✅ Subdomain berhasil dibuat!\n\n🌍 IP Address: <b>${escapeHTML(ip)}</b>\n📮 Panel: <b>${escapeHTML(panelName)}</b>\n📡 Node : <b>${escapeHTML(nodeName)}</b>`;
    await ctx.reply(teks, { parse_mode: 'HTML' });
  } catch (err) {
    await ctx.reply(`❌ Error saat eksekusi: ${escapeHTML(err.message)}`, { parse_mode: 'HTML' });
  }
}

/* =========================
   Downloader & Brat handlers
   ========================= */
function isUrl(s) { return /^https?:\/\//i.test(s || ''); }

async function handleTikTok(ctx, url) {
  if (!url || !isUrl(url)) {
    return ctx.reply(`*Contoh :* /tiktok link`, { parse_mode: 'Markdown' });
  }
  await ctx.reply('🔄 Memproses link TikTok...');
  try {
    const res = await tiktok(url);
    if (!res || !res.data) {
      return ctx.reply('Error! result tidak ditemukan');
    }
    const data = res.data;

    if (Array.isArray(data.images) && data.images.length) {
      const album = data.images.map((i, idx) => ({
        type: 'photo',
        media: i,
        caption: idx === 0 ? 'Tiktok Slide Downloader ✅' : undefined
      }));
      await ctx.telegram.sendMediaGroup(ctx.chat.id, album);
    } else {
      const videoUrl = data.hdplay || data.play || (data.origin_cover || data.dynamic_cover);
      if (videoUrl) {
        await ctx.replyWithVideo(videoUrl, { caption: 'Tiktok Downloader ✅' });
      } else {
        await ctx.reply('Video tidak ditemukan.');
      }
    }
    if (data.music) {
      await ctx.replyWithAudio(data.music, { caption: 'Audio TikTok 🎵' });
    }
  } catch (err) {
    console.error('tiktok error:', err);
    await ctx.reply('Terjadi kesalahan memproses link TikTok.');
  }
}

async function handleGit(ctx, repoUrl) {
  const regex = /(?:https|git)(?::\/\/|@)github\.com[\/:]([^\/:]+)\/(.+)/i;
  if (!repoUrl || !regex.test(repoUrl)) {
    return ctx.reply(`*Contoh :* /git linkrepo`, { parse_mode: 'Markdown' });
  }
  try {
    let [, user, repo] = repoUrl.match(regex) || [];
    repo = repo.replace(/\.git$/, '');
    const url = `https://api.github.com/repos/${user}/${repo}/zipball`;
    const head = await fetch(url, { method: 'HEAD' });
    const cd = head.headers.get('content-disposition') || '';
    const m = cd.match(/attachment; filename="?([^"]+)"?/);
    const filename = m ? m[1] : `${repo}.zip`;

    await ctx.replyWithDocument(url, {
      caption: 'Github Downloader ✅\n' + filename
    });
  } catch (e) {
    console.error(e);
    await ctx.reply('Error! Repositori tidak ditemukan atau terjadi kesalahan.');
  }
}

async function handleMediafire(ctx, url) {
  if (!url || !isUrl(url)) {
    return ctx.reply(`*Contoh:* /mediafire link`, { parse_mode: 'Markdown' });
  }
  try {
    const res = await mediafire(url);
    if (!res || !res.url) return ctx.reply('Error! result tidak ditemukan');

    await ctx.reply('🔍 Sedang mendeteksi MIME type...');
    const head = await fetch(res.url, { method: 'HEAD' });
    const mime = head.headers.get('content-type') || 'application/octet-stream';

    await ctx.replyWithDocument(res.url, {
      caption: `MediaFire Downloader ✅\n${res.fileName || ''}\n${mime}`
    });
  } catch (err) {
    console.error('mediafire error:', err);
    await ctx.reply('Gagal mengambil file dari MediaFire.');
  }
}

async function handlePlay(ctx, query) {
  if (!query) return ctx.reply(`*Contoh :* /play lagu sad 30detik`, { parse_mode: 'Markdown' });
  if (!Yts) {
    return ctx.reply('Fitur /play membutuhkan modul <code>yt-search</code>.\nJalankan: <code>npm i yt-search</code>', { parse_mode: 'HTML' });
  }
  await ctx.reply('Memproses pencarian audio 🔍');
  try {
    const ress = await Yts(query);
    if (!ress?.all?.length) return ctx.reply('Audio/vidio tidak ditemukan');
    const { title, url, thumbnail, timestamp, author } = ress.all[0];
    const result = await youtube.download(url.trim(), 'mp3');
    const caption = `🎵 ${title}\nDuration: ${timestamp} || Creator: ${author?.name || '-'}`;
    await ctx.replyWithAudio(result.downloadURL, { caption });
  } catch (err) {
    console.error('play error:', err);
    await ctx.reply('Gagal memproses audio YouTube.');
  }
}

async function handleBrat(ctx, text) {
  if (!text) return ctx.reply(`*Contoh:* /brat hallo aku yopandelreyz!`, { parse_mode: 'Markdown' });
  try {
    const { buffer } = await generateBrat(text);
    await ctx.replyWithSticker({ source: buffer });
  } catch (e) {
    console.error('brat error:', e);
    await ctx.reply('Gagal bikin sticker brat. Coba lagi ya.');
  }
}

/* =========================
   Feature Registration
   ========================= */
function registerFeatures(bot) {
  // setMyCommands (autocomplete) — gabungan baru + lama
  bot.telegram.setMyCommands([
    { command: 'start', description: 'Buka menu utama' },
    { command: 'menu', description: 'Buka menu utama' },
    { command: 'ping', description: 'Cek status VPS' },
    { command: 'installtemakay', description: 'Pasang tema Kay di Pterodactyl' },
    { command: 'installpanel', description: 'Install Panel Pterodactyl' },
    { command: 'startwings', description: 'Start/Config Wings' },
    { command: 'domain', description: 'Buat subdomain otomatis' },
    { command: 'tiktok', description: 'Downloader TikTok' },
    { command: 'git', description: 'Downloader GitHub (zip)' },
    { command: 'gitclone', description: 'Downloader GitHub (zip)' },
    { command: 'mediafire', description: 'Downloader MediaFire' },
    { command: 'play', description: 'Cari & unduh audio YouTube' },
    { command: 'brat', description: 'Buat sticker Brat dari teks' }
  ]).catch(() => {});

  // START & MENU
  bot.start(async (ctx) => {
    try {
      const text = startText(ctx);
      if (fs.existsSync(config.THUMB_PATH)) {
        await ctx.replyWithPhoto({ source: config.THUMB_PATH }, { caption: text, parse_mode: 'HTML', reply_markup: mainMenuKeyboard() });
      } else {
        await ctx.reply(text, { parse_mode: 'HTML', reply_markup: mainMenuKeyboard() });
      }
    } catch {
      await ctx.reply(startText(ctx), { parse_mode: 'HTML', reply_markup: mainMenuKeyboard() });
    }
  });
  bot.command('menu', async (ctx) => {
    await ctx.reply(startText(ctx), { parse_mode: 'HTML', reply_markup: mainMenuKeyboard() });
  });

  // Interactive menu actions (SAFE & robust)
  bot.action('menu:home', async (ctx) => {
    await ctx.answerCbQuery();
    await safeEdit(ctx, startText(ctx), mainMenuKeyboard());
  });
  bot.action('menu:panel', async (ctx) => {
    await ctx.answerCbQuery();
    await safeEdit(ctx, '<b>Panel Servers</b>\nPilih ukuran atau aksi.', panelSubmenuKeyboard());
  });
  bot.action('menu:admin', async (ctx) => {
    await ctx.answerCbQuery();
    await safeEdit(ctx, '<b>Admin Panel</b>\nPilih aksi di bawah ini.', adminSubmenuKeyboard());
  });
  bot.action('menu:reseller', async (ctx) => {
    await ctx.answerCbQuery();
    await safeEdit(ctx, '<b>Reseller Database</b>\nPilih aksi di bawah ini.', resellerSubmenuKeyboard());
  });
  bot.action('menu:vps', async (ctx) => {
    await ctx.answerCbQuery();
    await safeEdit(ctx, '<b>VPS & Domain</b>\nPilih aksi:', vpsSubmenuKeyboard());
  });

  // ===== Tambahan submenu Downloader / Search Song / Brat =====
  bot.action('menu:downloader', async (ctx) => {
    await ctx.answerCbQuery();
    const kb = {
      inline_keyboard: [
        [
          { text: 'TikTok', callback_data: 'dl:tiktok' },
          { text: 'GitHub', callback_data: 'dl:github' },
          { text: 'MediaFire', callback_data: 'dl:mediafire' }
        ],
        [{ text: '⬅️ Kembali', callback_data: 'menu:home' }]
      ]
    };
    await safeEdit(ctx, 'Pilih layanan downloader:', kb);
  });
  bot.action('menu:searchsong', async (ctx) => {
    await ctx.answerCbQuery();
    const prompt = await ctx.reply('Ketik judul lagu yang mau dicari (contoh: lagu sad 2025):', {
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'judul lagu' }
    });
    setPending(ctx, { type: 'search_song', data: {}, replyTo: prompt.message_id });
  });
  bot.action('menu:brat', async (ctx) => {
    await ctx.answerCbQuery();
    const prompt = await ctx.reply('Ketik teks untuk sticker Brat. Contoh: hallo aku yopandelreyz!', {
      reply_markup: { force_reply: true, selective: true, input_field_placeholder: 'teks sticker' }
    });
    setPending(ctx, { type: 'brat_text', data: {}, replyTo: prompt.message_id });
  });

  bot.action('dl:tiktok', async (ctx) => {
    await ctx.answerCbQuery();
    const prompt = await ctx.reply('Kirim link TikTok kamu di sini (awali dengan https://):', {
      reply_markup: { force_reply: true, selective: true }
    });
    setPending(ctx, { type: 'dl_tt', data: {}, replyTo: prompt.message_id });
  });
  bot.action('dl:github', async (ctx) => {
    await ctx.answerCbQuery();
    const prompt = await ctx.reply('Kirim link repo GitHub (contoh: https://github.com/user/repo):', {
      reply_markup: { force_reply: true, selective: true }
    });
    setPending(ctx, { type: 'dl_git', data: {}, replyTo: prompt.message_id });
  });
  bot.action('dl:mediafire', async (ctx) => {
    await ctx.answerCbQuery();
    const prompt = await ctx.reply('Kirim link MediaFire (awali dengan https://):', {
      reply_markup: { force_reply: true, selective: true }
    });
    setPending(ctx, { type: 'dl_mf', data: {}, replyTo: prompt.message_id });
  });

  // Panel submenu actions
  bot.action(/^create:(.+)$/, async (ctx) => {
    const sizeKey = ctx.match[1];
    await ctx.answerCbQuery(`Buat server ${sizeKey.toUpperCase()}`);
    if (!ensureAuthorized(ctx)) return;
    const prompt = await ctx.reply(`Masukkan <b>username,idTelegram</b> (ID opsional). Balas pesan ini.\nContoh: <b>skyzopedia,123456789</b>`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, input_field_placeholder: 'username,id (opsional)' }
    });
    setPending(ctx, { type: 'create', data: { sizeKey }, replyTo: prompt.message_id });
  });

  bot.action('panel:list', async (ctx) => {
    await ctx.answerCbQuery();
    await listPanel(ctx);
  });
  bot.action('panel:del', async (ctx) => {
    await ctx.answerCbQuery('Pilih server yang akan dihapus');
    await showDelPanelPage(ctx, 1, true);
  });

  // Admin submenu actions
  bot.action('admin:create', async (ctx) => {
    await ctx.answerCbQuery();
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    const prompt = await ctx.reply(`Masukkan <b>username,idTelegram</b> (ID opsional) untuk admin.\nContoh: <b>adminuser,123456</b>`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, input_field_placeholder: 'username,id (opsional)' }
    });
    setPending(ctx, { type: 'cadmin', data: {}, replyTo: prompt.message_id });
  });
  bot.action('admin:list', async (ctx) => { await ctx.answerCbQuery(); await listAdmins(ctx); });
  bot.action('admin:del', async (ctx) => {
    await ctx.answerCbQuery('Pilih admin yang akan dihapus');
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    const users = (await listPteroUsers()).filter(u => !!u.root_admin);
    if (!users.length) return ctx.reply('Tidak ada admin panel.');
    const perPage = 10;
    const page = 1;
    const totalPages = Math.max(1, Math.ceil(users.length / perPage));
    const start = (page - 1) * perPage;
    const slice = users.slice(start, start + perPage);
    const keyboard = slice.map(u => ([
      { text: `Hapus Admin: ${u.username} (ID:${u.id})`, callback_data: `deladmin_response ${u.id}` }
    ]));
    const nav = [];
    if (page < totalPages) nav.push({ text: 'Next ➡️', callback_data: `deladmin_page ${page + 1}` });
    if (nav.length) keyboard.push(nav);
    await ctx.reply(`Pilih admin panel yang akan dihapus (halaman ${page}/${totalPages}).`, { reply_markup: { inline_keyboard: keyboard } });
  });

  // Reseller submenu actions
  bot.action('reseller:add', async (ctx) => {
    await ctx.answerCbQuery();
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    const prompt = await ctx.reply(`Balas dengan <b>@username</b> atau <b>ID angka</b> untuk ditambahkan sebagai reseller.`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, input_field_placeholder: '@username atau ID' }
    });
    setPending(ctx, { type: 'reseller_add', data: {}, replyTo: prompt.message_id });
  });
  bot.action('reseller:del', async (ctx) => {
    await ctx.answerCbQuery();
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    const prompt = await ctx.reply(`Balas dengan <b>@username</b> atau <b>ID angka</b> reseller yang ingin dihapus.`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, input_field_placeholder: '@username atau ID' }
    });
    setPending(ctx, { type: 'reseller_del', data: {}, replyTo: prompt.message_id });
  });
  bot.action('reseller:list', async (ctx) => {
    await ctx.answerCbQuery();
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    try {
      const db = loadDB();
      if (!db.resellers.length) return ctx.reply('Tidak ada reseller.');
      const text = db.resellers.map((r, i) => `#${i + 1} • ${r.username ? '@' + r.username : '-'} • ID: ${r.id}`).join('\n');
      await ctx.reply(text);
    } catch (e) {
      await ctx.reply(`❌ Gagal mengambil list reseller: ${e.message}`);
    }
  });

  // VPS submenu actions
  bot.action('vps:temakay', async (ctx) => {
    await ctx.answerCbQuery();
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    const prompt = await ctx.reply(`Balas dengan format: <b>IpVps,PwVps</b> untuk memasang tema Kay.`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, input_field_placeholder: 'ipvps,pwvps' }
    });
    setPending(ctx, { type: 'temakay', data: {}, replyTo: prompt.message_id });
  });
  bot.action('vps:panel', async (ctx) => {
    await ctx.answerCbQuery();
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    const prompt = await ctx.reply(`Balas format: <b>ipvps|pwvps|panel.com|node.com|ram[|port]</b>`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, input_field_placeholder: 'ipvps|pw|panel|node|ram' }
    });
    setPending(ctx, { type: 'installpanel', data: {}, replyTo: prompt.message_id });
  });
  bot.action('vps:wings', async (ctx) => {
    await ctx.answerCbQuery();
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    const prompt = await ctx.reply(`Balas format: <b>ipvps|pwvps|token</b> untuk menjalankan wings.`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, input_field_placeholder: 'ipvps|pw|token' }
    });
    setPending(ctx, { type: 'wings', data: {}, replyTo: prompt.message_id });
  });
  bot.action('vps:domain', async (ctx) => {
    await ctx.answerCbQuery();
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    await domainHandlerFn(ctx, '');
    const prompt = await ctx.reply(`Balas format: <b>[nomor] host|ipvps</b>\nContoh: <b>1 panel|1.2.3.4</b>`, {
      parse_mode: 'HTML',
      reply_markup: { force_reply: true, input_field_placeholder: '1 panel|1.2.3.4' }
    });
    setPending(ctx, { type: 'domain', data: {}, replyTo: prompt.message_id });
  });

  // Global action: ping
  bot.action('action:ping', async (ctx) => {
    await ctx.answerCbQuery('Membaca status VPS...');
    const { text, parse_mode } = buildPingText();
    await ctx.reply(text, { parse_mode });
  });

  /* ====== Classic Commands (tetap didukung) ====== */
  const sizes = ['1gb','2gb','3gb','4gb','5gb','6gb','7gb','8gb','9gb','10gb','unlimited','unli'];
  sizes.forEach(cmd => {
    bot.command(cmd, async (ctx) => {
      const key = sizeToKey(cmd);
      if (!key) return ctx.reply('Size tidak dikenali.');
      return handleCreateServer(ctx, key);
    });
  });

  bot.command(['listpanel', 'listserver'], listPanel);

  bot.command('delpanel', async (ctx) => {
    if (!ensureAuthorized(ctx)) return;
    await showDelPanelPage(ctx, 1, true).catch(e => ctx.reply(`Gagal menampilkan daftar: ${e.message}`));
  });

  bot.action(/^delpanel_page\s+(\d+)$/, async (ctx) => {
    if (!ensureAuthorized(ctx)) return;
    const page = Number(ctx.match[1]);
    await showDelPanelPage(ctx, page).catch(e => ctx.answerCbQuery(`Error: ${e.message}`, { show_alert: true }));
  });

  bot.action(/^delpanel_response\s+(\d+)$/, async (ctx) => {
    if (!isOwner(ctx.from?.id)) {
      return ctx.answerCbQuery('Hanya Owner yang dapat menghapus server.', { show_alert: true });
    }
    const id = Number(ctx.match[1]);
    try {
      const detail = await getPteroServerById(id).catch(() => null);
      const serverName = detail?.name || '';
      await deletePteroServerById(id);

      let derivedUsername = '';
      if (serverName && serverName.endsWith('-server')) {
        derivedUsername = serverName.replace(/-server$/i, '');
      }
      const users = await listPteroUsers({ search: derivedUsername || serverName });
      const userToDelete = users.find(u =>
        (!u.root_admin) && (
          u.username?.toLowerCase() === derivedUsername.toLowerCase() ||
          u.first_name?.toLowerCase() === `${derivedUsername} server`.toLowerCase()
        )
      );
      if (userToDelete) {
        await deletePteroUserById(userToDelete.id).catch(() => {});
      }
      await ctx.answerCbQuery('Berhasil menghapus server.', { show_alert: false });
      await safeEdit(ctx, `✅ Berhasil hapus server (ID:${id}${serverName ? `, Nama:${serverName}` : ''}).`);
    } catch (e) {
      await ctx.answerCbQuery('Gagal menghapus server.', { show_alert: false });
      await ctx.reply(`❌ Gagal hapus server #${id}: ${e.message}`);
    }
  });

  bot.command('delpanel_all', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    try {
      const servers = await listPteroServers();
      let svOk = 0, svFail = 0;
      for (const s of servers) {
        try { await deletePteroServerById(s.id); svOk++; } catch { svFail++; }
      }
      const users = await listPteroUsers();
      let uOk = 0, uSkip = 0, uFail = 0;
      for (const u of users) {
        if (u.root_admin) { uSkip++; continue; }
        try { await deletePteroUserById(u.id); uOk++; } catch { uFail++; }
      }
      const msg = [
        '🗑️ Hapus Massal Selesai',
        `Server: OK ${svOk}, Gagal ${svFail}`,
        `User  : OK ${uOk}, Skip (admin) ${uSkip}, Gagal ${uFail}`
      ].join('\n');
      await ctx.reply(msg);
    } catch (e) {
      await ctx.reply(`❌ Gagal delpanel_all: ${e.message}`);
    }
  });

  bot.command('cadmin', async (ctx) => {
    const text = (ctx.message?.text || '').trim();
    const args = text.split(' ').slice(1).join(' ');
    await createAdminFromArgs(ctx, args);
  });

  bot.command('deladmin', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    const users = (await listPteroUsers()).filter(u => !!u.root_admin);
    if (!users.length) return ctx.reply('Tidak ada admin panel.');
    const perPage = 10;
    const page = 1;
    const totalPages = Math.max(1, Math.ceil(users.length / perPage));
    const start = (page - 1) * perPage;
    const slice = users.slice(start, start + perPage);
    const keyboard = slice.map(u => ([
      { text: `Hapus Admin: ${u.username} (ID:${u.id})`, callback_data: `deladmin_response ${u.id}` }
    ]));
    const nav = [];
    if (page < totalPages) nav.push({ text: 'Next ➡️', callback_data: `deladmin_page ${page + 1}` });
    if (nav.length) keyboard.push(nav);
    await ctx.reply(`Pilih admin panel yang akan dihapus (halaman ${page}/${totalPages}).`, { reply_markup: { inline_keyboard: keyboard } });
  });

  bot.action(/^deladmin_page\s+(\d+)$/, async (ctx) => {
    if (!isOwner(ctx.from?.id)) {
      return ctx.answerCbQuery('Owner only.', { show_alert: true });
    }
    const page = Number(ctx.match[1]);
    const users = (await listPteroUsers()).filter(u => !!u.root_admin);
    const perPage = 10;
    const totalPages = Math.max(1, Math.ceil(users.length / perPage));
    const start = (page - 1) * perPage;
    const slice = users.slice(start, start + perPage);
    const keyboard = slice.map(u => ([
      { text: `Hapus Admin: ${u.username} (ID:${u.id})`, callback_data: `deladmin_response ${u.id}` }
    ]));
    const nav = [];
    if (page > 1) nav.push({ text: '⬅️ Prev', callback_data: `deladmin_page ${page - 1}` });
    if (page < totalPages) nav.push({ text: 'Next ➡️', callback_data: `deladmin_page ${page + 1}` });
    if (nav.length) keyboard.push(nav);
    await safeEdit(ctx, `Pilih admin panel yang akan dihapus (halaman ${page}/${totalPages}).`, { inline_keyboard: keyboard });
  });

  bot.action(/^deladmin_response\s+(\d+)$/, async (ctx) => {
    if (!isOwner(ctx.from?.id)) {
      return ctx.answerCbQuery('Hanya Owner yang dapat menghapus admin.', { show_alert: true });
    }
    const id = Number(ctx.match[1]);
    try {
      await deletePteroUserById(id);
      await ctx.answerCbQuery('Berhasil menghapus admin.', { show_alert: false });
      await safeEdit(ctx, `✅ Berhasil hapus admin (ID:${id}).`);
    } catch (e) {
      await ctx.answerCbQuery('Gagal menghapus admin.', { show_alert: false });
      await ctx.reply(`❌ Gagal hapus admin #${id}: ${e.message}`);
    }
  });

  bot.command('listadmin', listAdmins);

  // Reseller legacy commands
  bot.command('addseller', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    try {
      let id = null;
      let username = null;

      if (ctx.message?.reply_to_message) {
        id = ctx.message.reply_to_message.from.id;
        username = ctx.message.reply_to_message.from.username || '';
      } else {
        const text = (ctx.message?.text || '').trim();
        const arg = text.split(' ').slice(1).join(' ').trim();
        if (!arg) return ctx.reply('Kirim dengan reply/mention/ID. Contoh: /addseller @user ATAU /addseller 123456789');
        if (/^\d+$/.test(arg)) {
          id = Number(arg);
          username = '';
        } else {
          username = arg.replace(/^@/, '');
        }
      }

      if (!id && username) {
        id = Date.now();
      }

      const ok = addReseller({ id, username });
      if (ok) return ctx.reply('Berhasil menambah reseller ✅');
      return ctx.reply('Reseller sudah ada di database.');
    } catch (e) {
      await ctx.reply(`❌ Gagal menambah reseller: ${e.message}`);
    }
  });

  bot.command('delseller', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    try {
      const text = (ctx.message?.text || '').trim();
      const arg = text.split(' ').slice(1).join(' ').trim();
      let id = null;
      const db = loadDB();
      if (ctx.message?.reply_to_message) {
        id = ctx.message.reply_to_message.from.id;
      } else if (arg && /^\d+$/.test(arg)) {
        id = Number(arg);
      } else if (arg) {
        const uname = arg.replace(/^@/, '');
        const found = db.resellers.find(r => (r.username || '').toLowerCase() === uname.toLowerCase());
        if (found) id = found.id;
      }
      if (!id) return ctx.reply('ID/username reseller tidak ditemukan.');
      const before = db.resellers.length;
      db.resellers = db.resellers.filter(r => Number(r.id) !== Number(id));
      saveDB(db);
      if (db.resellers.length < before) return ctx.reply('Berhasil menghapus reseller ✅');
      return ctx.reply('Reseller tidak ditemukan di database.');
    } catch (e) {
      await ctx.reply(`❌ Gagal menghapus reseller: ${e.message}`);
    }
  });

  bot.command('listseller', async (ctx) => {
    if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
    try {
      const db = loadDB();
      if (!db.resellers.length) return ctx.reply('Tidak ada reseller.');
      const text = db.resellers.map((r, i) => `#${i + 1} • ${r.username ? '@' + r.username : '-'} • ID: ${r.id}`).join('\n');
      await ctx.reply(text);
    } catch (e) {
      await ctx.reply(`❌ Gagal mengambil list reseller: ${e.message}`);
    }
  });

  // Ping command
  bot.command('ping', async (ctx) => {
    const { text, parse_mode } = buildPingText();
    await ctx.reply(text, { parse_mode });
  });

  // VPS/Domain commands (classic)
  bot.command('installtemakay', async (ctx) => {
    const args = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await installTemaKay(ctx, args);
  });
  bot.command('installpanel', async (ctx) => {
    const args = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await installPanel(ctx, args);
  });
  bot.command(['startwings','configurewings'], async (ctx) => {
    const args = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await startOrConfigureWings(ctx, args);
  });
  bot.command(['domain','subdomain','subdo'], async (ctx) => {
    const args = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await domainHandlerFn(ctx, args);
  });

  // ===== New Commands: Downloader, Search, Brat =====
  bot.command(['tiktok','tt','ttdl'], async (ctx) => {
    const url = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await handleTikTok(ctx, url);
  });
  bot.command(['git','gitclone'], async (ctx) => {
    const url = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await handleGit(ctx, url);
  });
  bot.command(['mediafire','mddl'], async (ctx) => {
    const url = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await handleMediafire(ctx, url);
  });
  bot.command(['play','playyt','ytplay'], async (ctx) => {
    const q = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await handlePlay(ctx, q);
  });
  bot.command('brat', async (ctx) => {
    const t = (ctx.message?.text || '').split(' ').slice(1).join(' ').trim();
    await handleBrat(ctx, t);
  });

  // ========= ForceReply handler =========
  bot.on('text', async (ctx, next) => {
    const p = getPending(ctx);
    if (!p) return next();
    const isReply = !!ctx.message?.reply_to_message && (ctx.message.reply_to_message.message_id === p.replyTo);
    if (!isReply) return next();

    const input = (ctx.message.text || '').trim();
    PENDING.delete(ctx.from.id);

    try {
      if (p.type === 'create') return handleCreateServer(ctx, p.data.sizeKey, input);
      if (p.type === 'cadmin') return createAdminFromArgs(ctx, input);
      if (p.type === 'reseller_add') {
        if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
        let id = null, username = null;
        if (/^\d+$/.test(input)) { id = Number(input); username = ''; }
        else { username = input.replace(/^@/, ''); id = Date.now(); }
        const ok = addReseller({ id, username });
        return ctx.reply(ok ? 'Berhasil menambah reseller ✅' : 'Reseller sudah ada di database.');
      }
      if (p.type === 'reseller_del') {
        if (!isOwner(ctx.from?.id)) return ctx.reply('Perintah khusus Owner.');
        const db = loadDB();
        let id = null;
        if (/^\d+$/.test(input)) id = Number(input);
        else {
          const uname = input.replace(/^@/, '');
          const found = db.resellers.find(r => (r.username || '').toLowerCase() === uname.toLowerCase());
          if (found) id = found.id;
        }
        if (!id) return ctx.reply('ID/username reseller tidak ditemukan.');
        const before = db.resellers.length;
        db.resellers = db.resellers.filter(r => Number(r.id) !== Number(id));
        saveDB(db);
        return ctx.reply(db.resellers.length < before ? 'Berhasil menghapus reseller ✅' : 'Reseller tidak ditemukan.');
      }
      if (p.type === 'temakay') return installTemaKay(ctx, input);
      if (p.type === 'installpanel') return installPanel(ctx, input);
      if (p.type === 'wings') return startOrConfigureWings(ctx, input);
      if (p.type === 'domain') return domainHandlerFn(ctx, input);

      // New pending types
      if (p.type === 'dl_tt') return handleTikTok(ctx, input);
      if (p.type === 'dl_git') return handleGit(ctx, input);
      if (p.type === 'dl_mf') return handleMediafire(ctx, input);
      if (p.type === 'search_song') return handlePlay(ctx, input);
      if (p.type === 'brat_text') return handleBrat(ctx, input);
    } catch (e) {
      return ctx.reply(`❌ Terjadi kesalahan: ${e.message}`);
    }
  });
}

module.exports = { registerFeatures };
