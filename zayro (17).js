// zayro.js — Zayro perps testnet (GIWA Sepolia, chainId 91342) multi-account
// wallet.txt : 1 private key EVM per baris (file tetap di Termux, jangan kirim ke chat)
// Urutan wallet = urutan akun. Akun 1 bind referral 69961778; akun 2+ bind kode akun 1
// (kode akun 1 diambil otomatis dan disimpan di refcode.txt).
// Session key per akun disimpan di folder sessions/ biar run berikutnya nggak daftar ulang.
// Username yang sudah diklaim disimpan di usernames.txt.
// Butuh: node + ethers (npm i ethers)
const { ethers } = require('ethers');
const fs = require('fs');
const readline = require('readline');

const API = 'https://zayro.trade/api-giwa';
const RPC = 'https://sepolia-rpc.giwa.io';
const CHAIN_ID = 91342;
const SESSION_KEYS = '0x33afd8645F67aE0587e2Fd2bBbF21B1dc7E72826';
const ORDERS = '0x7C24FE052B983925cE64bb6e1Ef4A05F02dAB18a';
const EXCHANGE = '0x77b52F32958d2b62BfB6FB090EFd572e5c547f7B'; // saldo USDC trading: balances(address), 6 desimal
const RELAYER = '0x0182557Aca1353f2e9956CEdd65d16d74ed6B34a';
const ZAYRO_TOKEN = '0xb075A37c43FBfD45239166E3AFBf752A9A533355';
const STAKING = '0x0ebc5Da986cE4Af4Bbdc754DBcC990B8105601eE';
const ZERO = '0x0000000000000000000000000000000000000000';
const REF_CODE = '69961778'; // kode dari link Rime, dipakai akun 1 saja
const SWAP_ETH = '0.001';    // min swap; 0.001 ETH = 10 USDC (rate 10000)
let TRADE_MARGIN_USDC = 10; // dipilih di menu pas mode trade
let TRADE_LEVERAGE = 10; // dipilih di menu pas mode trade
let TRADE_IS_LONG = true; // dipilih di menu: 1 long / 2 short

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((res) => rl.question(q, (a) => res(a.trim())));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, body) {
  const r = await fetch(API + path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j };
}

function reason(j) {
  if (!j || typeof j !== 'object') return '';
  return j.reason || j.error || j.message || '';
}

function pointsLine(j) {
  if (!j || typeof j !== 'object') return '?';
  const parts = [`poin ${j.points ?? '?'}`];
  if (j.missionPoints !== undefined) parts.push(`mission ${j.missionPoints}`);
  if (j.tradingPoints !== undefined) parts.push(`trading ${j.tradingPoints}`);
  if (j.referralPoints !== undefined) parts.push(`referral ${j.referralPoints}`);
  if (j.trades !== undefined) parts.push(`trades ${j.trades}`);
  return parts.join(' | ');
}

function loadWallets() {
  if (!fs.existsSync('wallet.txt')) { console.log('wallet.txt tidak ditemukan.'); process.exit(1); }
  return fs.readFileSync('wallet.txt', 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
}

async function ensureSessionKey(wallet, provider) {
  const addr = wallet.address;
  fs.mkdirSync('sessions', { recursive: true });
  const f = `sessions/${addr}.json`;
  const sk = new ethers.Contract(SESSION_KEYS, [
    'function nonces(address) view returns (uint256)',
    'function isValidSessionKey(address,address) view returns (bool)'
  ], provider);
  const keyValid = async (keyAddr) => { try { return await sk.isValidSessionKey(addr, keyAddr); } catch { return false; } };

  if (fs.existsSync(f)) {
    const cached = new ethers.Wallet(JSON.parse(fs.readFileSync(f, 'utf8')).pk);
    if (await keyValid(cached.address)) return cached;
    console.log('[session] key lama tidak valid on-chain, daftar ulang...');
    fs.unlinkSync(f);
  }
  const session = ethers.Wallet.createRandom();
  const nonce = await sk.nonces(addr);
  const expiry = Math.floor(Date.now() / 1000) + 29 * 86400;
  const domain = { name: 'Zayro SessionKeyManager', version: '2', chainId: CHAIN_ID, verifyingContract: SESSION_KEYS };
  const types = { RegisterSessionKey: [
    { name: 'user', type: 'address' }, { name: 'sessionKey', type: 'address' },
    { name: 'feeAddress', type: 'address' }, { name: 'expiry', type: 'uint64' },
    { name: 'nonce', type: 'uint256' } ] };
  const message = { user: addr, sessionKey: session.address, feeAddress: ZERO, expiry, nonce };
  const signature = await wallet.signTypedData(domain, types, message);
  const res = await api('/session-key', { user: addr, sessionKey: session.address, feeAddress: ZERO, expiry: String(expiry), signature });
  if (res.status !== 200 || res.j.ok === false) throw new Error(`daftar session-key gagal (${res.status} ${reason(res.j)})`);
  fs.writeFileSync(f, JSON.stringify({ pk: session.privateKey }), { mode: 0o600 });
  // Tunggu sampai key beneran valid on-chain (registrasi relayer butuh waktu ke-mine)
  for (let i = 0; i < 10; i++) {
    if (await keyValid(session.address)) break;
    if (i === 0) console.log('[session] nunggu one-click trading aktif on-chain...');
    await sleep(3000);
  }
  return session;
}

async function ssign(session, msg) {
  return { sessionKey: session.address, signature: await session.signMessage(msg) };
}

async function getPoints(addr) {
  const p = await api('/points/' + addr);
  return p.j;
}

// Saldo USDC di Exchange (hasil swap masuk sini, bukan ke wallet).
async function getUsdc(addr, provider) {
  try {
    const ex = new ethers.Contract(EXCHANGE, ['function balances(address) view returns (uint256)'], provider);
    const b = await ex.balances(addr);
    return Number(ethers.formatUnits(b, 6)).toFixed(2);
  } catch { return '?'; }
}

async function getMissions(addr) {
  const m = await api('/missions/' + addr);
  const list = m.j.missions || m.j.data || (Array.isArray(m.j) ? m.j : []);
  return Array.isArray(list) ? list : [];
}

async function claimMission(addr, session, id, url) {
  const low = addr.toLowerCase();
  const at = Date.now();
  const sig = await ssign(session, `zayro mission: ${low} ${id} at ${at}`);
  return api('/missions/claim', { user: addr, ...sig, mission: id, at, ...(url ? { url } : {}) });
}

async function getOwnCode(addr, session) {
  const low = addr.toLowerCase();
  const sig = await ssign(session, `zayro code: ${low}`);
  const rc = await api('/referral/code', { user: addr, ...sig });
  const code = rc.j.code || rc.j.referralCode || (rc.j.data && (rc.j.data.code || rc.j.data.referralCode));
  return { status: rc.status, code, raw: rc.j };
}

async function bindReferral(addr, session, code) {
  const low = addr.toLowerCase();
  const variants = [
    () => `zayro referral: ${low} joins with code ${code}`,
    () => `zayro referral: ${addr} joins with code ${code}`,
    () => `zayro referral: ${low} joins with code ${code} at ${Date.now()}`
  ];
  let last;
  for (let i = 0; i < variants.length; i++) {
    const at = Date.now();
    const sig = await ssign(session, variants[i]());
    last = await api('/referral/bind', { user: addr, ...sig, code, at });
    if (last.status === 200 && last.j.ok !== false) return { ...last, variant: i + 1 };
    if (!/signature/i.test(reason(last.j))) break; // error lain: berhenti, bukan soal format pesan
  }
  return last;
}

function loadUsernames() {
  const map = {};
  if (fs.existsSync('usernames.txt')) {
    for (const line of fs.readFileSync('usernames.txt', 'utf8').split('\n')) {
      const [a, n] = line.trim().split(/\s+/);
      if (a && n) map[a.toLowerCase()] = n;
    }
  }
  return map;
}

const NAME_WORDS = ['zephyr', 'onyx', 'vortex', 'quartz', 'ember', 'lunar', 'cobalt', 'velvet', 'orbit', 'pixel', 'nova', 'echo', 'drift', 'flare', 'misty', 'raven', 'solar', 'tundra', 'umbra', 'wave'];
function randomName() {
  return NAME_WORDS[Math.floor(Math.random() * NAME_WORDS.length)] + Math.floor(Math.random() * 9000 + 1000);
}

async function claimUsername(addr, session) {
  const low = addr.toLowerCase();
  const saved = loadUsernames();
  if (saved[low]) return { name: saved[low], already: true };
  for (let i = 0; i < 5; i++) {
    const name = randomName();
    const at = Date.now();
    const sig = await ssign(session, `zayro name: ${low} ${name} at ${at}`);
    const n = await api('/names', { user: addr, ...sig, name, at });
    if (n.status === 200) {
      fs.appendFileSync('usernames.txt', `${addr} ${name}\n`);
      return { name, already: false };
    }
    if (i === 4) return { name: null, status: n.status, raw: n.j };
  }
}

async function claimMatchingMissions(addr, session, regex, label) {
  const ms = await getMissions(addr);
  for (const m of ms) {
    if (regex.test(m.id) && !m.done) {
      const cl = await claimMission(addr, session, m.id);
      console.log(`[${label}] ${m.id} -> ${cl.status === 200 ? 'OK' : `gagal (${cl.status} ${reason(cl.j)})`}`);
    }
  }
}

// Mode task: klaim semua mission yang bisa diklaim lewat API.
// Mission X (post/quote/reply/content/story) dan bug (review) di-skip, butuh aksi manual.
const TASK_CLAIMABLE = ['checkin', 'name', 'referred', 'trade', 'follow', 'notify', 'staked', 'invite'];
async function claimAllTasks(addr, session) {
  const ms = await getMissions(addr);
  for (const m of ms) {
    if (m.done) continue;
    if (!TASK_CLAIMABLE.includes(m.claim)) {
      console.log(`[task] ${m.id} (+${m.points}) skip (butuh X/review)`);
      continue;
    }
    if (m.claim === 'name') await claimUsername(addr, session);
    const cl = await claimMission(addr, session, m.id);
    if (cl.status === 200) { console.log(`[task] ${m.id} (+${m.points}) -> OK`); continue; }
    // Server kadang balas 500 padahal klaimnya masuk — cek ulang statusnya dulu
    await sleep(3000);
    const ms2 = await getMissions(addr);
    const now = ms2.find((x) => x.id === m.id);
    if (now && now.done) console.log(`[task] ${m.id} (+${m.points}) -> OK (server balas ${cl.status} tapi ke-kredit)`);
    else console.log(`[task] ${m.id} (+${m.points}) -> gagal (${cl.status} ${reason(cl.j)})`);
  }
}

async function doSwap(wallet, provider, usdcTarget) {
  const bal = await provider.getBalance(wallet.address);
  // Mode swap: swap persis sebesar target USDC. Mode trade: secukupnya buat margin (rate 10000 USDC/ETH), min 0.001 ETH
  const ethNeeded = usdcTarget
    ? Math.max(parseFloat(SWAP_ETH), usdcTarget / 10000)
    : Math.max(parseFloat(SWAP_ETH), (TRADE_MARGIN_USDC * 1.2) / 10000);
  const need = ethers.parseEther(ethNeeded.toFixed(6));
  if (bal < need + ethers.parseEther('0.0002')) {
    return { ok: false, msg: `saldo test ETH kurang (${ethers.formatEther(bal)}), isi dari faucet dulu` };
  }
  const tx = await wallet.sendTransaction({ to: RELAYER, value: need });
  await tx.wait(2);
  // Relayer kadang 500 kalau tx belum ke-index di RPC-nya — retry POST pakai hash yang sama
  let res = null;
  for (let i = 0; i < 4; i++) {
    res = await api('/swap', { hash: tx.hash });
    if (res.status === 200 && res.j.ok !== false) break;
    if (i < 3) await sleep(10000);
  }
  const ok = res.status === 200 && res.j.ok !== false;
  return { ok, msg: ok ? `OK (${ethNeeded.toFixed(4)} ETH -> USDC)` : `gagal (${res.status} ${reason(res.j)}) hash: ${tx.hash}` };
}

// Stake semua ZAYRO di wallet biar mission 'staked' (+100/hari) bisa diklaim.
// ZAYRO cuma didapat dari trade yang close rugi (100 ZAYRO per $1 rugi).
async function doStake(wallet) {
  const token = new ethers.Contract(ZAYRO_TOKEN, [
    'function balanceOf(address) view returns (uint256)',
    'function allowance(address,address) view returns (uint256)',
    'function approve(address,uint256) returns (bool)'
  ], wallet);
  const staking = new ethers.Contract(STAKING, [
    'function staked(address) view returns (uint256)',
    'function stake(uint256)'
  ], wallet);
  const already = await staking.staked(wallet.address);
  if (already > 0n) { console.log(`[stake] sudah stake ${ethers.formatEther(already)} ZAYRO`); return; }
  const bal = await token.balanceOf(wallet.address);
  if (bal === 0n) { console.log('[stake] ZAYRO 0 — kalah trade dulu biar ke-mint'); return; }
  const allow = await token.allowance(wallet.address, STAKING);
  if (allow < bal) {
    const atx = await token.approve(STAKING, ethers.MaxUint256);
    await atx.wait();
  }
  const tx = await staking.stake(bal);
  await tx.wait();
  console.log(`[stake] OK stake ${ethers.formatEther(bal)} ZAYRO`);
}

// Kirim 1 close intent; retry kalau exchange lagi sibuk (code Busy).
async function sendClose(addr, session, positionId) {
  const domain = { name: 'Zayro Orders', version: '2', chainId: CHAIN_ID, verifyingContract: ORDERS };
  const closeTypes = { CloseIntent: [
    { name: 'user', type: 'address' }, { name: 'positionId', type: 'uint256' },
    { name: 'limitPrice', type: 'uint256' }, { name: 'deadline', type: 'uint64' },
    { name: 'nonce', type: 'uint256' } ] };
  let close = null;
  for (let i = 0; i < 10; i++) {
    const cmsg = { user: addr, positionId: BigInt(positionId), limitPrice: 0n, deadline: BigInt(Math.floor(Date.now() / 1000) + 300), nonce: BigInt(ethers.hexlify(ethers.randomBytes(32))) };
    const csig = await session.signTypedData(domain, closeTypes, cmsg);
    const cint = { user: addr, positionId: cmsg.positionId.toString(), limitPrice: '0', deadline: cmsg.deadline.toString(), nonce: cmsg.nonce.toString() };
    close = await api('/close', { intent: cint, signature: csig });
    if (close.status === 200 && close.j.ok !== false) break;
    if (!/busy/i.test(reason(close.j)) && close.j.code !== 'Busy') break;
    if (i < 9) await sleep(5000);
  }
  return close;
}

async function doFirstTrade(addr, session, isLong) {
  const domain = { name: 'Zayro Orders', version: '2', chainId: CHAIN_ID, verifyingContract: ORDERS };
  const openTypes = { OpenIntent: [
    { name: 'user', type: 'address' }, { name: 'instrumentId', type: 'uint32' },
    { name: 'isLong', type: 'bool' }, { name: 'fromQueued', type: 'bool' },
    { name: 'leverage', type: 'uint32' }, { name: 'margin', type: 'uint128' },
    { name: 'limitPrice', type: 'uint256' }, { name: 'deadline', type: 'uint64' },
    { name: 'nonce', type: 'uint256' } ] };
  // Relayer bisa balas HTTP 200 tapi ok:false (gagal on-chain) — itu dianggap gagal.
  // Perilaku situs (manual): klik buy pertama sering ga ada respon apa-apa,
  // klik kedua baru keproses (one-click trading, ga ada popup konfirm wallet).
  // Jadi: kalau open pertama gagal / posisi ga muncul dan ga ada antrean,
  // kirim open lagi sekali (klik kedua), baru polling posisi.
  const sendOpen = async () => {
    // Exchange bisa balas code Busy ("nothing was sent") — aman di-retry,
    // sama kayak close: sampai 10x, jeda 5 detik.
    let res = null;
    for (let i = 0; i < 10; i++) {
      const msg = {
        user: addr, instrumentId: 0, isLong, fromQueued: false,
        leverage: TRADE_LEVERAGE, margin: BigInt(Math.round(TRADE_MARGIN_USDC * 1e6)),
        limitPrice: 0n, deadline: BigInt(Math.floor(Date.now() / 1000) + 300),
        nonce: BigInt(ethers.hexlify(ethers.randomBytes(32)))
      };
      const signature = await session.signTypedData(domain, openTypes, msg);
      const intent = { ...msg, margin: msg.margin.toString(), limitPrice: '0', deadline: msg.deadline.toString(), nonce: msg.nonce.toString() };
      res = await api('/open', { intent, signature });
      const busy = res.j && (res.j.code === 'Busy' || /busy/i.test(reason(res.j)));
      if (!busy) break;
      if (i === 0) console.log('[trade] exchange sibuk (Busy), retry...');
      if (i < 9) await sleep(5000);
    }
    return res;
  };
  const openIdOf = (j) => j.positionId || j.id || (j.position && j.position.id) || (j.data && (j.data.positionId || j.data.id));
  const findPosition = async () => {
    const acc = await api('/account/' + addr);
    const poss = acc.j.positions || (acc.j.data && acc.j.data.positions) || [];
    const ords = acc.j.orders || (acc.j.data && acc.j.data.orders) || [];
    return {
      pid: (Array.isArray(poss) && poss.length) ? (poss[0].id || poss[0].positionId) : null,
      queued: Array.isArray(ords) ? ords.length : 0
    };
  };

  let open = await sendOpen();
  let openOk = open.status === 200 && (open.j.ok !== false || open.j.pending);
  console.log(`[trade] open -> ${openOk ? 'OK' : `gagal (${open.status} ${reason(open.j)})`}`);
  if (!openOk) console.log('  detail:', JSON.stringify(open.j).slice(0, 250));
  let positionId = openOk ? openIdOf(open.j) : null;

  let sent = 1;
  for (let i = 0; i < 20 && !positionId; i++) {
    await sleep(3000);
    const f = await findPosition();
    positionId = f.pid;
    if (positionId) break;
    // ~15 detik ga ada posisi & ga ada antrean -> klik kedua (sekali aja)
    if (i === 4 && sent === 1 && f.queued === 0) {
      console.log('[trade] open pertama ga ada respon, klik kedua...');
      open = await sendOpen();
      sent++;
      openOk = open.status === 200 && (open.j.ok !== false || open.j.pending);
      console.log(`[trade] open kedua -> ${openOk ? 'OK' : `gagal (${open.status} ${reason(open.j)})`}`);
      if (!openOk) console.log('  detail:', JSON.stringify(open.j).slice(0, 250));
      positionId = openOk ? openIdOf(open.j) : null;
    }
  }
  if (!positionId && !openOk) return false;
  if (!positionId) { console.log('[trade] positionId tidak ketemu, posisi dibiarkan terbuka (testnet)'); return true; }

  const close = await sendClose(addr, session, positionId);
  const closeOk = close.status === 200 && close.j.ok !== false;
  console.log(`[trade] close -> ${closeOk ? 'OK' : `gagal (${close.status} ${reason(close.j)})`}`);
  if (!closeOk) console.log('  detail:', JSON.stringify(close.j).slice(0, 250));
  if (closeOk) {
    // Close juga butuh beberapa detik buat ke-eksekusi — tunggu posisinya hilang
    for (let i = 0; i < 10; i++) {
      const acc = await api('/account/' + addr);
      const poss = acc.j.positions || (acc.j.data && acc.j.data.positions) || [];
      if (!Array.isArray(poss) || !poss.some((p) => String(p.id || p.positionId) === String(positionId))) break;
      await sleep(3000);
    }
  }
  return true;
}

// Tutup semua posisi terbuka akun ini (buat posisi yang nyangkut dari web/run sebelumnya).
async function doCloseAll(addr, session) {
  const acc = await api('/account/' + addr);
  const poss = acc.j.positions || (acc.j.data && acc.j.data.positions) || [];
  if (!Array.isArray(poss) || !poss.length) { console.log('[close] tidak ada posisi terbuka'); return; }
  for (const p of poss) {
    const pid = p.id || p.positionId;
    const close = await sendClose(addr, session, pid);
    const ok = close.status === 200 && close.j.ok !== false;
    console.log(`[close] posisi ${pid} -> ${ok ? 'OK' : `gagal (${close.status} ${reason(close.j)})`}`);
    if (!ok) console.log('  detail:', JSON.stringify(close.j).slice(0, 250));
    await sleep(1500);
  }
}

async function doSpin(addr, session) {
  const low = addr.toLowerCase();
  const at = Date.now();
  const sig = await ssign(session, `zayro case: ${low} at ${at}`);
  return api('/cases', { user: addr, ...sig, at });
}

async function mainCode(provider, pks) {
  if (fs.existsSync('refcode.txt')) {
    const c = fs.readFileSync('refcode.txt', 'utf8').trim();
    if (c) return c;
  }
  const w1 = new ethers.Wallet(pks[0], provider);
  const s1 = await ensureSessionKey(w1, provider);
  const { code, status, raw } = await getOwnCode(w1.address, s1);
  if (!code) throw new Error(`ambil kode akun 1 gagal (${status} ${reason(raw)})`);
  fs.writeFileSync('refcode.txt', code + '\n');
  return code;
}

async function runAccount(idx, pk, provider, mode, pks) {
  const wallet = new ethers.Wallet(pk, provider);
  const addr = wallet.address;
  console.log(`\n===== Akun ${idx + 1}: ${addr} =====`);
  const session = await ensureSessionKey(wallet, provider);
  console.log('[session] one-click trading ON');
  console.log('[points] awal:', pointsLine(await getPoints(addr)));
  console.log('[usdc]', await getUsdc(addr, provider));

  if (mode === 'cek') {
    const ms = await getMissions(addr);
    console.log('[missions]');
    for (const m of ms) console.log(`  - ${m.id}${m.done ? ' (done)' : ''}`);
    if (!ms.length) console.log('  (kosong)');
    return;
  }

  if (mode === 'setup' || mode === 'semua') {
    const code = idx === 0 ? REF_CODE : await mainCode(provider, pks);
    const pts = await getPoints(addr);
    let bound = !!(pts.referrer && !/^0x0+$/.test(pts.referrer));
    if (bound) {
      console.log('[referral] sudah bind, skip');
    } else {
      const b = await bindReferral(addr, session, code);
      bound = b.status === 200 && b.j.ok !== false;
      if (bound) {
        console.log(`[referral] bind ${code} -> OK (varian ${b.variant})`);
      } else {
        // Bind dobel / server error kadang balas 500 padahal sudah ter-bind — cek ulang
        const pts2 = await getPoints(addr);
        bound = !!(pts2.referrer && !/^0x0+$/.test(pts2.referrer));
        console.log(bound
          ? `[referral] bind ${code} -> OK (server balas ${b.status} tapi ter-bind)`
          : `[referral] bind ${code} -> gagal (${b.status} ${reason(b.j)})`);
      }
    }
    if (bound) {
      await claimMatchingMissions(addr, session, /referr/i, 'mission-referred');
      const at = Date.now();
      const sig = await ssign(session, `zayro claim: ${addr.toLowerCase()} at ${at}`);
      const rc = await api('/referral/claim', { user: addr, ...sig, at });
      console.log(`[referral-claim] -> ${rc.status === 200 ? 'OK' : `gagal (${rc.status} ${reason(rc.j)})`}`);
    }
    const un = await claimUsername(addr, session);
    console.log(un.name ? `[username] ${un.name}${un.already ? ' (sudah ada)' : ' diklaim'}` : `[username] gagal (${un.status} ${reason(un.raw)})`);
    if (un.name) await claimMatchingMissions(addr, session, /name|username/i, 'mission-username');
  }

  if (mode === 'setup' || mode === 'checkin' || mode === 'semua') {
    const c = await claimMission(addr, session, 'checkin');
    console.log(`[checkin] -> ${c.status === 200 ? (c.j.points !== undefined ? `OK (+${c.j.points} poin)` : 'OK') : `gagal (${c.status} ${reason(c.j)})`}`);
  }

  if (mode === 'trade' || mode === 'semua') {
    const sw = await doSwap(wallet, provider);
    console.log('[swap]', sw.msg);
    if (sw.ok) {
      await doFirstTrade(addr, session, TRADE_IS_LONG);
      await claimMatchingMissions(addr, session, /trade/i, 'mission-trade');
    }
  }

  if (mode === 'task' || mode === 'semua') {
    await doStake(wallet);
    await claimAllTasks(addr, session);
  }

  if (mode === 'openclose') {
    await doFirstTrade(addr, session, TRADE_IS_LONG);
  }

  if (mode === 'close') {
    await doCloseAll(addr, session);
  }

  if (mode === 'swap') {
    const sw = await doSwap(wallet, provider, TRADE_MARGIN_USDC);
    console.log('[swap]', sw.msg);
  }

  if (mode === 'spin' || mode === 'semua') {
    let count = 0;
    while (count < 100) {
      const now = await getPoints(addr);
      const n = Number(now.points);
      if (isNaN(n) || n < 500) {
        console.log(`[spin] selesai, poin ${isNaN(n) ? '?' : n} < 500 (total spin: ${count})`);
        break;
      }
      const sp = await doSpin(addr, session);
      count++;
      if (sp.status === 200 && sp.j.ok !== false) {
        const d = sp.j.draw || {};
        console.log(`[spin ${count}] -> ${d.name || d.prize || 'OK'}`);
      } else {
        console.log(`[spin ${count}] gagal (${sp.status} ${reason(sp.j)})`);
        break;
      }
      await sleep(1500);
    }
  }

  console.log('[points] akhir:', pointsLine(await getPoints(addr)));
}

(async () => {
  const pks = loadWallets();
  console.log(`Total wallet: ${pks.length}\n`);
  console.log('Pilih akun:');
  console.log('1. 1 akun');
  console.log('2. semua');
  console.log('3. from X to end');
  const sel = await ask('Pilih (1-3): ');
  let indexes = [];
  if (sel === '1') {
    const n = parseInt(await ask('Akun nomor berapa: '), 10);
    indexes = [n - 1];
  } else if (sel === '3') {
    const n = parseInt(await ask('From akun nomor: '), 10);
    indexes = pks.map((_, i) => i).filter((i) => i >= n - 1);
  } else {
    indexes = pks.map((_, i) => i);
  }
  console.log(`Akun yang jalan: ${indexes.map((i) => i + 1).join(', ')}\n`);
  console.log('Pilih mode:');
  console.log('1. setup (referral + username + checkin)');
  console.log('2. trade pertama (swap + open + close)');
  console.log('3. checkin harian');
  console.log('4. spin (kalau poin >= 500)');
  console.log('5. semua');
  console.log('6. cek poin + missions');
  console.log('7. cek poin + USDC ringkas (tanpa session, cepat)');
  console.log('8. print alamat (buat kirim ke Muse, claim faucet)');
  console.log('9. task (klaim mission: follow/notify/staked/invite/dll)');
  console.log('10. trade open+close (tanpa swap)');
  console.log('11. close posisi (tutup posisi terbuka)');
  console.log('12. swap (ETH -> USDC aja, tanpa trade)');
  const m = await ask('Pilih (1-12): ');
  const mode = { 1: 'setup', 2: 'trade', 3: 'checkin', 4: 'spin', 5: 'semua', 6: 'cek', 7: 'poin', 8: 'alamat', 9: 'task', 10: 'openclose', 11: 'close', 12: 'swap' }[m] || 'cek';
  if (mode === 'swap') {
    const mm = await ask('Mau swap berapa USDC? (min 10): ');
    const mv = parseFloat(mm);
    TRADE_MARGIN_USDC = mv >= 10 ? mv : 10;
    console.log(`Swap: ${TRADE_MARGIN_USDC} USDC`);
  }
  if (mode === 'trade' || mode === 'semua' || mode === 'openclose') {
    console.log('Arah trade:');
    console.log('1. long');
    console.log('2. short');
    const d = await ask('Pilih (1-2): ');
    TRADE_IS_LONG = d !== '2';
    console.log(`Arah: ${TRADE_IS_LONG ? 'long' : 'short'}`);
    const mm = await ask('Margin per trade (USDC, min 10): ');
    const mv = parseFloat(mm);
    TRADE_MARGIN_USDC = mv >= 10 ? mv : 10;
    console.log(`Margin: ${TRADE_MARGIN_USDC} USDC`);
    console.log('Leverage:');
    console.log('1. 10x');
    console.log('2. 25x');
    console.log('3. 50x');
    console.log('4. 100x');
    console.log('5. 250x');
    console.log('6. 500x');
    console.log('7. 1000x');
    const lv = await ask('Pilih (1-7): ');
    TRADE_LEVERAGE = { 1: 10, 2: 25, 3: 50, 4: 100, 5: 250, 6: 500, 7: 1000 }[lv] || 10;
    console.log(`Leverage: ${TRADE_LEVERAGE}x`);
  }
  rl.close();

  if (mode === 'alamat') {
    const lines = pks.map((pk, i) => `${i + 1} ${new ethers.Wallet(pk).address}`);
    fs.writeFileSync('addresses.txt', lines.join('\n') + '\n');
    for (const l of lines) console.log(l);
    console.log('\nTersimpan di addresses.txt — kirim file itu ke Muse.');
    return;
  }

  if (mode === 'poin') {
    const provider = new ethers.JsonRpcProvider(RPC, CHAIN_ID);
    for (const i of indexes) {
      const w = new ethers.Wallet(pks[i]);
      const j = await getPoints(w.address);
      const u = await getUsdc(w.address, provider);
      console.log(`Akun ${i + 1} (${w.address.slice(0, 6)}..${w.address.slice(-4)}): ${pointsLine(j)} | USDC ${u}`);
    }
    console.log('\nSelesai.');
    return;
  }

  const provider = new ethers.JsonRpcProvider(RPC, CHAIN_ID);
  for (const i of indexes) {
    try {
      await runAccount(i, pks[i], provider, mode, pks);
    } catch (e) {
      console.log(`[error] akun ${i + 1}: ${e.message}`);
    }
    await sleep(1500);
  }
  console.log('\nSelesai.');
})().catch((e) => { console.error('ERR', e.message); process.exit(1); });
