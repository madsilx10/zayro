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
const RELAYER = '0x0182557Aca1353f2e9956CEdd65d16d74ed6B34a';
const ZERO = '0x0000000000000000000000000000000000000000';
const REF_CODE = '69961778'; // kode dari link Rime, dipakai akun 1 saja
const SWAP_ETH = '0.001';    // min swap; 0.001 ETH = 10 USDC (rate 10000)
const TRADE_MARGIN_USDC = 10; // margin trade pertama
const TRADE_LEVERAGE = 10;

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

function loadWallets() {
  if (!fs.existsSync('wallet.txt')) { console.log('wallet.txt tidak ditemukan.'); process.exit(1); }
  return fs.readFileSync('wallet.txt', 'utf8').split('\n').map((s) => s.trim()).filter(Boolean);
}

async function ensureSessionKey(wallet, provider) {
  const addr = wallet.address;
  fs.mkdirSync('sessions', { recursive: true });
  const f = `sessions/${addr}.json`;
  if (fs.existsSync(f)) {
    return new ethers.Wallet(JSON.parse(fs.readFileSync(f, 'utf8')).pk);
  }
  const session = ethers.Wallet.createRandom();
  const sk = new ethers.Contract(SESSION_KEYS, ['function nonces(address) view returns (uint256)'], provider);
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
  if (res.status !== 200) throw new Error(`daftar session-key gagal (${res.status}): ${JSON.stringify(res.j).slice(0, 200)}`);
  fs.writeFileSync(f, JSON.stringify({ pk: session.privateKey }), { mode: 0o600 });
  return session;
}

async function ssign(session, msg) {
  return { sessionKey: session.address, signature: await session.signMessage(msg) };
}

async function getPoints(addr) {
  const p = await api('/points/' + addr);
  return p.j;
}

function pointsNum(j) {
  if (!j || typeof j !== 'object') return null;
  for (const k of ['points', 'total', 'balance', 'score']) {
    if (j[k] !== undefined && !isNaN(Number(j[k]))) return Number(j[k]);
  }
  return null;
}

async function getMissions(addr) {
  const m = await api('/missions/' + addr);
  const list = m.j.missions || m.j.data || (Array.isArray(m.j) ? m.j : []);
  return Array.isArray(list) ? list : [];
}

async function claimMission(addr, session, id) {
  const low = addr.toLowerCase();
  const at = Date.now();
  const sig = await ssign(session, `zayro mission: ${low} ${id} at ${at}`);
  return api('/missions/claim', { user: addr, ...sig, mission: id, at });
}

async function getOwnCode(addr, session) {
  const low = addr.toLowerCase();
  const sig = await ssign(session, `zayro code: ${low}`);
  const rc = await api('/referral/code', { user: addr, ...sig });
  const code = rc.j.code || rc.j.referralCode || (rc.j.data && (rc.j.data.code || rc.j.data.referralCode));
  return { status: rc.status, code, raw: rc.j };
}

async function bindReferral(addr, session, code) {
  const at = Date.now();
  const sig = await ssign(session, `zayro referral: ${addr} joins with code ${code}`);
  return api('/referral/bind', { user: addr, ...sig, code, at });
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

async function doSwap(wallet, provider) {
  const bal = await provider.getBalance(wallet.address);
  const need = ethers.parseEther(SWAP_ETH);
  if (bal < need + ethers.parseEther('0.0002')) {
    return { ok: false, msg: `saldo test ETH kurang (${ethers.formatEther(bal)}), isi dari faucet dulu` };
  }
  const tx = await wallet.sendTransaction({ to: RELAYER, value: need });
  await tx.wait();
  const res = await api('/swap', { hash: tx.hash });
  return { ok: res.status === 200, msg: `swap ${SWAP_ETH} ETH tx ${tx.hash.slice(0, 10)}.. -> ${res.status} ${JSON.stringify(res.j).slice(0, 150)}` };
}

async function doFirstTrade(addr, session) {
  const domain = { name: 'Zayro Orders', version: '2', chainId: CHAIN_ID, verifyingContract: ORDERS };
  const openTypes = { OpenIntent: [
    { name: 'user', type: 'address' }, { name: 'instrumentId', type: 'uint256' },
    { name: 'isLong', type: 'bool' }, { name: 'fromQueued', type: 'bool' },
    { name: 'leverage', type: 'uint256' }, { name: 'margin', type: 'uint128' },
    { name: 'limitPrice', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' } ] };
  const intent = {
    user: addr, instrumentId: 0, isLong: true, fromQueued: false,
    leverage: TRADE_LEVERAGE, margin: String(TRADE_MARGIN_USDC * 1e6),
    limitPrice: 0, deadline: Math.floor(Date.now() / 1000) + 300,
    nonce: ethers.hexlify(ethers.randomBytes(32))
  };
  const signature = await session.signTypedData(domain, openTypes, intent);
  const open = await api('/open', { intent, signature });
  console.log(`[trade] open -> ${open.status} ${JSON.stringify(open.j).slice(0, 250)}`);
  if (open.status !== 200) return false;

  // cari positionId: dari response open, atau dari /account
  let positionId = open.j.positionId || open.j.id || (open.j.position && open.j.position.id) || (open.j.data && (open.j.data.positionId || open.j.data.id));
  if (!positionId) {
    await sleep(2000);
    const acc = await api('/account/' + addr);
    const poss = acc.j.positions || (acc.j.data && acc.j.data.positions) || [];
    if (Array.isArray(poss) && poss.length) positionId = poss[0].id || poss[0].positionId;
    console.log(`[trade] account -> ${JSON.stringify(acc.j).slice(0, 250)}`);
  }
  if (!positionId) { console.log('[trade] positionId tidak ketemu, posisi dibiarkan terbuka (testnet)'); return true; }

  const closeTypes = { CloseIntent: [
    { name: 'user', type: 'address' }, { name: 'positionId', type: 'uint256' },
    { name: 'limitPrice', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' } ] };
  const cint = { user: addr, positionId: String(positionId), limitPrice: 0, deadline: Math.floor(Date.now() / 1000) + 300, nonce: ethers.hexlify(ethers.randomBytes(32)) };
  const csig = await session.signTypedData(domain, closeTypes, cint);
  const close = await api('/close', { intent: cint, signature: csig });
  console.log(`[trade] close -> ${close.status} ${JSON.stringify(close.j).slice(0, 250)}`);
  return true;
}

async function doSpin(addr, session) {
  const low = addr.toLowerCase();
  const at = Date.now();
  const sig = await ssign(session, `zayro case: ${low} at ${at}`);
  return api('/cases', { user: addr, ...sig, at });
}

async function mainCode(provider, pks) {
  // kode referral akun 1: dari file, atau ambil live
  if (fs.existsSync('refcode.txt')) {
    const c = fs.readFileSync('refcode.txt', 'utf8').trim();
    if (c) return c;
  }
  const w1 = new ethers.Wallet(pks[0], provider);
  const s1 = await ensureSessionKey(w1, provider);
  const { code, status, raw } = await getOwnCode(w1.address, s1);
  if (!code) throw new Error(`ambil kode akun 1 gagal (${status}): ${JSON.stringify(raw).slice(0, 200)}`);
  fs.writeFileSync('refcode.txt', code + '\n');
  return code;
}

async function runAccount(idx, pk, provider, mode, pks) {
  const wallet = new ethers.Wallet(pk, provider);
  const addr = wallet.address;
  console.log(`\n===== Wallet ${idx + 1}: ${addr} =====`);
  const session = await ensureSessionKey(wallet, provider);
  console.log('[session] ok');

  const before = await getPoints(addr);
  console.log('[points] awal:', JSON.stringify(before).slice(0, 200));

  if (mode === 'cek') {
    const ms = await getMissions(addr);
    console.log('[missions]', ms.map((x) => `${x.id}${x.done ? ':done' : ''}`).join(', ') || '(kosong)');
    return;
  }

  if (mode === 'setup' || mode === 'semua') {
    // referral: akun 1 -> REF_CODE, akun lain -> kode akun 1
    const code = idx === 0 ? REF_CODE : await mainCode(provider, pks);
    const b = await bindReferral(addr, session, code);
    console.log(`[referral] bind ${code} -> ${b.status} ${JSON.stringify(b.j).slice(0, 200)}`);
    // username
    const un = await claimUsername(addr, session);
    console.log(un.name ? `[username] ${un.name}${un.already ? ' (sudah ada)' : ' diklaim'}` : `[username] gagal (${un.status}): ${JSON.stringify(un.raw).slice(0, 200)}`);
  }

  if (mode === 'setup' || mode === 'checkin' || mode === 'semua') {
    const c = await claimMission(addr, session, 'checkin');
    console.log(`[checkin] -> ${c.status} ${JSON.stringify(c.j).slice(0, 200)}`);
  }

  if (mode === 'trade' || mode === 'semua') {
    const sw = await doSwap(wallet, provider);
    console.log('[swap]', sw.msg);
    if (sw.ok) {
      await doFirstTrade(addr, session);
      // klaim mission trade kalau ada di list dan belum done
      const ms = await getMissions(addr);
      for (const m of ms) {
        if (/trade/i.test(m.id) && !m.done) {
          const cl = await claimMission(addr, session, m.id);
          console.log(`[mission] ${m.id} -> ${cl.status} ${JSON.stringify(cl.j).slice(0, 200)}`);
        }
      }
    }
  }

  if (mode === 'spin' || mode === 'semua') {
    const now = await getPoints(addr);
    const n = pointsNum(now);
    if (n !== null && n >= 500) {
      const sp = await doSpin(addr, session);
      console.log(`[spin] -> ${sp.status} ${JSON.stringify(sp.j).slice(0, 300)}`);
    } else {
      console.log(`[spin] skip, poin ${n === null ? JSON.stringify(now).slice(0, 120) : n} < 500`);
    }
  }

  const after = await getPoints(addr);
  console.log('[points] akhir:', JSON.stringify(after).slice(0, 200));
}

(async () => {
  const pks = loadWallets();
  console.log(`Total wallet: ${pks.length}`);
  const sel = await ask('Pilih akun: [1] 1 akun  [2] semua  [3] from X to end : ');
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
  console.log(`Akun yang jalan: ${indexes.map((i) => i + 1).join(', ')}`);
  const m = await ask('Mode: [1] setup (referral+username+checkin)  [2] trade pertama  [3] checkin  [4] spin  [5] semua  [6] cek poin : ');
  const mode = { 1: 'setup', 2: 'trade', 3: 'checkin', 4: 'spin', 5: 'semua', 6: 'cek' }[m] || 'cek';
  rl.close();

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
