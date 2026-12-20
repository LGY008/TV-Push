const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { spawn, execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');

let mainWindow = null;
let isQuitting = false;
const activeChildren = new Set();

/* ---------- 运行日志落盘 ------------------------------------------------ */
let logFilePath = '';
function getLogFilePath() {
  if (logFilePath) return logFilePath;
  try { logFilePath = path.join(app.getPath('userData'), 'tvpush.log'); }
  catch (_) { logFilePath = path.join(os.tmpdir(), 'tvpush.log'); }
  return logFilePath;
}
function writeLog(text) {
  if (!text) return;
  try {
    const p = getLogFilePath();
    const stamp = new Date().toISOString().replace('T', ' ').slice(0, 19);
    fs.appendFileSync(p, `[${stamp}] ${String(text).replace(/\r/g, '')}${/\n$/.test(text) ? '' : '\n'}`, 'utf8');
    // 超过 2MB 保留最近 1MB,避免无限增长
    if (fs.statSync(p).size > 2 * 1024 * 1024) {
      const b = fs.readFileSync(p);
      fs.writeFileSync(p, b.slice(-1024 * 1024));
    }
  } catch (_) {}
}
function makeLogger(event) {
  return (text, kind = 'adb') => {
    if (event.sender && !event.sender.isDestroyed()) {
      event.sender.send('adb:log', { text, kind });
    }
    writeLog(text);
  };
}

/* ---------- ADB 可执行文件定位 ------------------------------------------ */
function getAdbPath() {
  const base = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..');
  const candidates = [
    path.join(base, 'bin', 'platform-tools', 'adb.exe'),
    path.join(base, 'bin', 'platform-tools', 'adb'),
    path.join(base, 'bin', 'adb.exe'),
    path.join(base, 'bin', 'adb'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0];
}

/* ---------- 通用命令执行 ------------------------------------------------ */
function runAdb(args, opts = {}) {
  const { onLog, timeoutMs = 0 } = opts;
  return new Promise((resolve) => {
    const adb = getAdbPath();
    let child;
    try {
      child = spawn(adb, args, { windowsHide: true });
      activeChildren.add(child);
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = timeoutMs
      ? setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs)
      : null;

    const pump = (stream, isErr) => (buf) => {
      const text = buf.toString();
      if (isErr) stderr += text; else stdout += text;
      if (onLog) onLog(text, isErr); else writeLog(text);
    };
    child.stdout.on('data', pump(child.stdout, false));
    child.stderr.on('data', pump(child.stderr, true));
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      activeChildren.delete(child);
      resolve({ code: -1, stdout, stderr: stderr + String(err) });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      activeChildren.delete(child);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

/* ---------- 设备信息 ---------------------------------------------------- */
const INFO_PROPS = [
  'ro.product.model',
  'ro.product.brand',
  'ro.product.manufacturer',
  'ro.build.version.release',
  'ro.build.version.sdk',
  'ro.serialno',
];

async function getDeviceInfo(serial) {
  const info = { serial };
  for (const prop of INFO_PROPS) {
    const r = await runAdb(['-s', serial, 'shell', 'getprop', prop], { timeoutMs: 8000 });
    info[prop] = r.stdout.replace(/\s+/g, ' ').trim();
  }
  const wm = await runAdb(['-s', serial, 'shell', 'wm', 'size'], { timeoutMs: 8000 });
  info['resolution'] = wm.stdout.replace(/\s+/g, ' ').trim();
  const density = await runAdb(['-s', serial, 'shell', 'wm', 'density'], { timeoutMs: 8000 });
  info['density'] = density.stdout.replace(/\s+/g, ' ').trim();
  return info;
}

/* ---------- 窗口创建 ---------------------------------------------------- */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 900,
    minHeight: 620,
    title: 'TV Push 电视助手',
    backgroundColor: '#0f1420',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // 阻止把拖进窗口的文件当成页面导航,交给渲染进程的 drop 事件处理
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());

  const devUrl = process.env.VITE_DEV_SERVER_URL || 'http://localhost:5173';
  if (process.env.NODE_ENV === 'development' || !app.isPackaged) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist-react', 'index.html'));
  }
}

app.whenReady().then(() => {
  // 清理上次异常退出可能残留的 adb server(它持有内置 adb.exe 的文件句柄)
  try {
    execFileSync(getAdbPath(), ['kill-server'], {
      timeout: 6000, windowsHide: true, stdio: 'ignore',
    });
  } catch (_) {}
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && !isQuitting) createWindow();
  });
});

/* ---------- 退出清理:关闭 adb server,释放文件夹占用 ------------------- */
function cleanupAdb() {
  // 终止仍在运行的 adb 子进程(如未完成的 push / install)
  for (const child of activeChildren) {
    try { child.kill(); } catch (_) {}
  }
  activeChildren.clear();
  // adb server 常驻监听 5037 并锁定 bin/platform-tools/adb.exe,
  // 不主动关闭会导致软件退出后整个安装目录仍被占用、无法剪切或移动。
  try {
    execFileSync(getAdbPath(), ['kill-server'], {
      timeout: 6000, windowsHide: true, stdio: 'ignore',
    });
  } catch (_) {}
}

app.on('before-quit', () => {
  if (isQuitting) return;
  isQuitting = true;
  cleanupAdb();
});

app.on('window-all-closed', () => {
  app.quit();
});

/* ---------- IPC: ADB 命令 ---------------------------------------------- */
ipcMain.handle('adb:connect', async (_e, ip, port) => {
  port = port || 5555;
  const target = `${ip}:${port}`;
  const r = await runAdb(['connect', target], { timeoutMs: 15000 });
  const combined = (r.stdout + r.stderr).trim();
  const ok = /connected to/i.test(combined) && !/unable to connect|cannot connect|failed to connect/i.test(combined);
  return { ok, target, message: combined };
});

ipcMain.handle('adb:disconnect', async (_e, target) => {
  const args = target ? ['disconnect', target] : ['disconnect'];
  const r = await runAdb(args, { timeoutMs: 10000 });
  return { ok: r.code === 0, message: (r.stdout + r.stderr).trim() };
});

ipcMain.handle('adb:devices', async () => {
  const r = await runAdb(['devices', '-l'], { timeoutMs: 10000 });
  const lines = r.stdout.split(/\r?\n/).slice(1);
  const devices = [];
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2) {
      const serial = parts[0];
      const state = parts[1];
      if (/^(device|offline|unauthorized|recovery|sideload)$/.test(state)) {
        const modelMatch = line.match(/model:(\S+)/);
        const productMatch = line.match(/product:(\S+)/);
        devices.push({
          serial,
          state,
          model: modelMatch ? modelMatch[1] : '',
          product: productMatch ? productMatch[1] : '',
        });
      }
    }
  }
  return { devices, raw: r.stdout };
});

/* ---------- 局域网设备扫描 -------------------------------------------- */
// 获取本机所有非回环 IPv4 网段前缀(如 192.168.1)
function getLocalSubnets() {
  const nets = os.networkInterfaces();
  const prefixes = [];
  const virtualKeywords = /virtual|vmware|virtualbox|vethernet|wsl|docker|tap|loopback/i;
  for (const name of Object.keys(nets)) {
    if (virtualKeywords.test(name)) continue;
    for (const n of nets[name] || []) {
      if (n.family === 'IPv4' && !n.internal && n.address) {
        const p = n.address.split('.').slice(0, 3).join('.');
        if (!prefixes.includes(p)) prefixes.push(p);
      }
    }
  }
  // 极端情况下(网卡名都是虚拟关键字)回退:不过滤名称
  if (prefixes.length === 0) {
    for (const name of Object.keys(nets)) {
      for (const n of nets[name] || []) {
        if (n.family === 'IPv4' && !n.internal && n.address) {
          const p = n.address.split('.').slice(0, 3).join('.');
          if (!prefixes.includes(p)) prefixes.push(p);
        }
      }
    }
  }
  return prefixes;
}

// 单个端口探测:可连接即视为有设备监听 ADB 端口
function probePort(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (_) {}
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try { socket.connect(port, host); } catch (_) { finish(false); }
  });
}

// 并发扫描整个网段的指定端口
async function scanSubnet(prefix, port, onTick) {
  const hosts = [];
  for (let i = 1; i <= 254; i++) hosts.push(`${prefix}.${i}`);
  const openIps = [];
  const CONCURRENCY = 48;
  let cursor = 0;
  let done = 0;
  const worker = async () => {
    while (cursor < hosts.length) {
      const host = hosts[cursor++];
      if (await probePort(host, port, 1200)) openIps.push(host);
      done++;
      if (onTick) onTick(done / hosts.length, openIps.length);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return openIps;
}

// 对开放 ADB 端口的 IP 建立连接并读取设备名称
async function describeScannedDevice(ip, port) {
  const target = `${ip}:${port}`;
  const r = await runAdb(['connect', target], { timeoutMs: 10000 });
  const combined = (r.stdout + r.stderr).trim();
  const connected = /connected to/i.test(combined) &&
    !/unable to connect|cannot connect|failed to connect/i.test(combined);
  const base = { ip, port, target, name: ip, model: '', brand: '', androidVersion: '', connected };
  if (!connected) return base;

  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const [m, b, v] = await Promise.all([
    runAdb(['-s', target, 'shell', 'getprop', 'ro.product.model'], { timeoutMs: 8000 }),
    runAdb(['-s', target, 'shell', 'getprop', 'ro.product.brand'], { timeoutMs: 8000 }),
    runAdb(['-s', target, 'shell', 'getprop', 'ro.build.version.release'], { timeoutMs: 8000 }),
  ]);
  const model = clean(m.stdout);
  const brand = clean(b.stdout);
  const androidVersion = clean(v.stdout);
  const name = [brand, model].filter(Boolean).join(' ') || ip;
  return { ...base, name, model, brand, androidVersion };
}

ipcMain.handle('adb:scan', async (event, portArg) => {
  const port = Number(portArg) || 5555;
  const emit = (percent, found, phase) => {
    if (event.sender && !event.sender.isDestroyed()) {
      event.sender.send('adb:scan-progress', { percent, found, phase });
    }
  };
  try {
    emit(0, 0, '正在获取本机网段');
    const prefixes = getLocalSubnets();
    if (prefixes.length === 0) {
      return { ok: false, devices: [], prefixes, error: '未找到可用的局域网网卡' };
    }
    const foundIps = [];
    for (let i = 0; i < prefixes.length; i++) {
      const ips = await scanSubnet(prefixes[i], port, (ratio, count) => {
        emit(Math.round(((i + ratio) / prefixes.length) * 65), count, `正在扫描 ${prefixes[i]}.x`);
      });
      foundIps.push(...ips);
    }
    const unique = [...new Set(foundIps)];
    const devices = [];
    for (let i = 0; i < unique.length; i++) {
      const d = await describeScannedDevice(unique[i], port);
      devices.push(d);
      emit(Math.round(65 + ((i + 1) / unique.length) * 35),
        devices.filter((x) => x.connected).length, '正在读取设备名称');
    }
    emit(100, devices.filter((x) => x.connected).length, '扫描完成');
    return { ok: true, devices, prefixes };
  } catch (e) {
    return { ok: false, devices: [], prefixes: [], error: String((e && e.message) || e) };
  }
});

ipcMain.handle('adb:device-info', async (_e, serial) => {
  return await getDeviceInfo(serial);
});

/* ---------- 电视端文件校验 / 媒体库刷新 -------------------------------- */
// 去掉尾斜杠,便于拼接完整远程路径
function normalizeRemoteDir(dir) {
  return (dir || '/sdcard/Download/').trim().replace(/\/+$/, '') || '/sdcard/Download';
}

// 注意:adb shell 后面的整条命令必须作为「单个参数」传入,
// 否则含空格或中文的路径会被 adb 拆成多个参数导致失败。
async function listRemoteDir(serial, dir) {
  const d = normalizeRemoteDir(dir);
  const r = await runAdb(['-s', serial, 'shell', `ls -la "${d}"`], { timeoutMs: 12000 });
  return { code: r.code, listing: (r.stdout + r.stderr).trim(), dir: d };
}

async function verifyPushedFile(serial, dir, fileName) {
  const { listing } = await listRemoteDir(serial, dir);
  const hit = listing.split(/\r?\n/).find((l) => l.includes(fileName));
  return { found: !!hit, line: hit || '', listing };
}

// 给 adb shell 的单个参数加单引号(路径可能含中文、空格、& 等)
function shellQuote(s) {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function contentCallOk(r) {
  const out = (r.stdout + r.stderr).trim();
  return r.code === 0 && !r.timedOut && !/Exception|Unknown method|not found|Permission denial/i.test(out);
}

// 把 adb push 写入的文件「发布」到 MediaStore。
// Android 10+ 起,adb push 经 FUSE 写 /sdcard 时 MediaProvider 会插入一条
// is_pending=1 的占位记录,且 duration/width/height/date_modified 都是 NULL。
// 所有 App(媒体中心/相册/文件管理器)查询 MediaStore 时默认过滤 is_pending=1,
// 所以文件明明在磁盘上、ls 也能看到,应用里却完全不显示。
// 旧的 MEDIA_SCANNER_SCAN_FILE / MEDIA_MOUNTED 广播在 Android 14 已废弃且属于
// protected broadcast,shell 发送无效。真正有效的通道是 MediaProvider 暴露的
// content call:scan_file(单文件,会把 is_pending 置 0 并补齐元数据) 和
// scan_volume(整卷,兜底覆盖所有未发布记录,对中文/空格文件名同样有效)。
async function publishMediaFile(serial, remotePath) {
  const c = `content call --uri content://media --method scan_file --arg ${shellQuote(remotePath)}`;
  const r = await runAdb(['-s', serial, 'shell', c], { timeoutMs: 30000 });
  return { ok: contentCallOk(r), output: (r.stdout + r.stderr).trim() };
}

async function publishVolume(serial) {
  const c = 'content call --uri content://media --method scan_volume --arg external_primary';
  const r = await runAdb(['-s', serial, 'shell', c], { timeoutMs: 60000 });
  return { ok: contentCallOk(r), output: (r.stdout + r.stderr).trim() };
}

// 单文件推送后的媒体库发布:先精确发布该文件,再用整卷扫描兜底
async function triggerMediaScan(serial, remotePath) {
  let published = false;
  const out = [];
  const a = await publishMediaFile(serial, remotePath);
  out.push(a.output);
  published = a.ok;
  // FUSE 回调插入占位记录可能略滞后,整卷扫描兜底最可靠
  const b = await publishVolume(serial);
  out.push(b.output);
  published = published || b.ok;
  return { published, output: out.filter(Boolean).join('\n') };
}

// 推送输出是否含明确的失败信号(只匹配 adb 的错误行,避免命中文件名)
function hasAdbError(text) {
  return /(?:^|\n)\s*(?:adb:\s*)?error\s*[:\]]|failed to (?:copy|push|stat|open|create)|no such file or directory|permission denied|read-only file system|device (?:not found|offline|unauthorized)/i.test(text);
}

/* ---------- APK Manifest 解析(给多屏互动安装提供包名/版本) ----------- */
// 只依赖 Node 内置模块:读 zip 中央目录拿到 AndroidManifest.xml 并解析 AXML
function zipEntry(buf, name) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 APK(zip)');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('APK 中央目录损坏');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const fname = buf.toString('utf8', p + 46, p + 46 + nlen);
    if (fname === name) {
      const lnlen = buf.readUInt16LE(lho + 26);
      const lelen = buf.readUInt16LE(lho + 28);
      const start = lho + 30 + lnlen + lelen;
      const raw = buf.slice(start, start + csize);
      return method === 8 ? zlib.inflateRawSync(raw) : raw;
    }
    p += 46 + nlen + elen + clen;
  }
  throw new Error('APK 中缺少 AndroidManifest.xml');
}

function parseStringPool(buf, start) {
  const headerSize = buf.readUInt16LE(start + 2);
  const size = buf.readUInt32LE(start + 4);
  const stringCount = buf.readUInt32LE(start + 8);
  const flags = buf.readUInt32LE(start + 16);
  const stringsStart = buf.readUInt32LE(start + 20);
  const utf8 = (flags & 0x100) !== 0;
  const offsets = [];
  for (let i = 0; i < stringCount; i++) offsets.push(buf.readUInt32LE(start + headerSize + i * 4));
  const base = start + stringsStart;
  const strs = offsets.map((off) => {
    let p = base + off;
    try {
      if (utf8) {
        let n = buf[p++];
        if (n & 0x80) n = ((n & 0x7f) << 8) | buf[p++];
        let bytes = buf[p++];
        if (bytes & 0x80) bytes = ((bytes & 0x7f) << 8) | buf[p++];
        return buf.toString('utf8', p, p + bytes);
      }
      let n = buf.readUInt16LE(p); p += 2;
      if (n & 0x8000) { n = ((n & 0x7fff) << 16) | buf.readUInt16LE(p); p += 2; }
      return buf.toString('utf16le', p, p + n * 2);
    } catch (_) { return ''; }
  });
  return { strs, end: start + size };
}

function parseApkManifest(apkPath) {
  const axml = zipEntry(fs.readFileSync(apkPath), 'AndroidManifest.xml');
  let pool = null;
  let p = 8;
  const out = { package: '', versionCode: '', label: '' };
  while (p + 8 <= axml.length) {
    const type = axml.readUInt16LE(p);
    const headerSize = axml.readUInt16LE(p + 2);
    const size = axml.readUInt32LE(p + 4);
    if (size < 8 || p + size > axml.length) break;
    if (type === 0x0001) pool = parseStringPool(axml, p);
    if (type === 0x0102 && pool) {
      const attrStart = axml.readUInt16LE(p + 24);
      const attrSize = axml.readUInt16LE(p + 26);
      const attrCount = axml.readUInt16LE(p + 28);
      const tag = pool.strs[axml.readUInt32LE(p + 20)] || '';
      const attrs = [];
      for (let i = 0; i < attrCount; i++) {
        const a = p + 16 + attrStart + i * attrSize;
        if (a + 20 > axml.length) break;
        attrs.push({
          name: pool.strs[axml.readUInt32LE(a + 4)] || '',
          raw: pool.strs[axml.readUInt32LE(a + 8)] || '',
          dtype: axml.readUInt8(a + 15),
          data: axml.readUInt32LE(a + 16),
        });
      }
      if (tag === 'manifest') {
        for (const a of attrs) {
          if (a.name === 'package') out.package = a.raw;
          if (a.name === 'versionCode') out.versionCode = a.dtype === 0x10 ? String(a.data) : a.raw;
        }
      }
      if (tag === 'application') {
        for (const a of attrs) if (a.name === 'label' && a.raw) out.label = a.raw;
      }
    }
    p += size;
  }
  return out;
}

/* ---------- TCL 多屏互动(6553)安装通道 ------------------------------- */
// 雷鸟/TCL 新固件在系统安装器里内置校验链,PmStrategy 一律拒绝 adb/pm 安装
// (INSTALL_FAILED_VERIFICATION_FAILURE: Install not allowed),改设置开关无效。
// 多屏互动 com.tcl.MultiScreenInteraction_TV 以系统 uid 运行,用 PackageInstaller
// 会话安装,能过校验。这里复刻它和手机 App 的 6553 协议:
//   4 字节大端长度 + UTF-8,字段用 >> 分隔;159>>1>>0 握手;150>> 心跳;
//   223>>INSTALL>>包名>>名称>>下载地址>>2>>版本>>大小MB>>>>>>md5(地址) 发起推送;
//   149>>14 / 149>>15 模拟「右 → 确认」自动同意;223>>PROGRESS 阶段 5 = 装好。
const TCAST_PORT = 6553;
const TCAST_SERVE_PORT = 8765;

function tcastSend(sock, text) {
  const d = Buffer.from(text, 'utf8');
  const h = Buffer.alloc(4);
  h.writeInt32BE(d.length, 0);
  sock.write(Buffer.concat([h, d]));
}

function probeTcast(ip, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const s = new net.Socket();
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      try { s.destroy(); } catch (_) {}
      resolve(v);
    };
    s.setTimeout(timeoutMs);
    s.once('connect', () => finish(true));
    s.once('timeout', () => finish(false));
    s.once('error', () => finish(false));
    try { s.connect(TCAST_PORT, ip); } catch (_) { finish(false); }
  });
}

function tcastFrames(buf) {
  const out = [];
  while (buf.length >= 4) {
    const n = buf.readInt32BE(0);
    if (n < 0 || n > 1000000) return { msgs: out, rest: Buffer.alloc(0) };
    if (buf.length < 4 + n) break;
    out.push(buf.toString('utf8', 4, 4 + n));
    buf = buf.slice(4 + n);
  }
  return { msgs: out, rest: buf };
}

async function tcastInstall(event, serial, apkPath, onStage) {
  const log = makeLogger(event);
  const ip = String(serial).split(':')[0];
  if (!ip) throw new Error('无法从设备地址解析电视 IP');
  const info = parseApkManifest(apkPath);
  const stat = fs.statSync(apkPath);
  const pkg = info.package || 'tvpush.app';
  const label = info.label || path.basename(apkPath, '.apk') || 'APK';
  const version = info.versionCode || '100';
  const sizeMB = String(Math.max(1, Math.round(stat.size / 1024 / 1024)));
  log(`> APK 信息: ${pkg} · versionCode ${version} · ${sizeMB} MB\n`, 'info');

  if (!(await probeTcast(ip, 3000))) {
    throw new Error('电视未开放多屏互动端口 6553(设置里需开启「多屏互动」)');
  }

  const server = http.createServer((req, res) => {
    log(`> 电视正在下载 APK: ${req.method} ${req.url}\n`, 'info');
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Length', String(stat.size));
    const stream = fs.createReadStream(apkPath);
    stream.on('error', () => { try { res.destroy(); } catch (_) {} });
    stream.pipe(res);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(TCAST_SERVE_PORT, '127.0.0.1', resolve);
  });

  const url = `http://127.0.0.1:${TCAST_SERVE_PORT}/tvpush.apk`;
  const pathMd5 = crypto.createHash('md5').update(url).digest('hex');
  const installMsg = ['223', 'INSTALL', pkg, label, url, '2', version, sizeMB, '', '', '', pathMd5].join('>>');

  try {
    await runAdb(['connect', serial], { timeoutMs: 15000 });
    const rev = await runAdb(
      ['-s', serial, 'reverse', `tcp:${TCAST_SERVE_PORT}`, `tcp:${TCAST_SERVE_PORT}`],
      { timeoutMs: 15000 }
    );
    const revOut = (rev.stdout + rev.stderr).trim();
    log(`> adb reverse tcp:${TCAST_SERVE_PORT} 建立下载隧道: ${revOut || 'OK'}\n`, 'info');
    log(`> 通过多屏互动(6553)发起应用推送: ${installMsg}\n`, 'info');

    return await new Promise((resolve) => {
      const sock = net.createConnection({ host: ip, port: TCAST_PORT });
      let buf = Buffer.alloc(0);
      let finished = false;
      let sawProgress = false;
      const deadline = Date.now() + 240000;
      const done = (result) => {
        if (finished) return;
        finished = true;
        clearInterval(beat);
        try { sock.destroy(); } catch (_) {}
        resolve(result);
      };
      const beat = setInterval(() => {
        if (Date.now() > deadline) { done({ ok: false, message: '等待电视安装结果超时' }); return; }
        if (!sock.destroyed) tcastSend(sock, '150>>');
      }, 5000);

      sock.setTimeout(1000);
      sock.on('connect', () => {
        tcastSend(sock, '159>>1>>0');
        setTimeout(() => { if (!sock.destroyed) tcastSend(sock, installMsg); }, 300);
      });
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const parsed = tcastFrames(buf);
        buf = parsed.rest;
        for (const text of parsed.msgs) {
          if (text.length < 400 && !/^150>>YES/.test(text)) log(`[多屏互动] ${text}\n`, 'adb');
          const parts = text.split('>>');
          if (parts[0] !== '223') continue;
          if (parts[1] === 'INSTALL') {
            if (parts[4] === 'confirm_pending') {
              log('> 电视已弹出接收确认框,自动按「右 → 确认」...\n', 'info');
              setTimeout(() => { if (!sock.destroyed) tcastSend(sock, '149>>14'); }, 400);
              setTimeout(() => { if (!sock.destroyed) tcastSend(sock, '149>>15'); }, 1200);
              // 兜底:部分固件的协议按键不生效,用 ADB 遥控按键再补一次
              setTimeout(async () => {
                if (sawProgress || finished) return;
                await runAdb(['-s', serial, 'shell', 'input keyevent 22'], { timeoutMs: 10000 });
                await runAdb(['-s', serial, 'shell', 'input keyevent 66'], { timeoutMs: 10000 });
              }, 2400);
            } else if (parts[4] === 'denied') {
              done({ ok: false, message: '电视上拒绝了这次应用推送' });
            }
          } else if (parts[1] === 'PROGRESS' && parts[2] === pkg) {
            sawProgress = true;
            const stage = parts[4];
            const pct = Number(parts[5] || 0);
            if (stage === '1') {
              onStage?.(`电视下载中 ${pct}%`, pct);
            } else if (stage === '3') {
              onStage?.('电视正在安装...', 100);
            } else if (stage === '5') {
              log('> 多屏互动推送安装完成 ✓\n', 'ok');
              done({ ok: true, message: 'Success (通过「多屏互动」通道安装完成)', package: pkg });
            } else if (stage === '2' || stage === '4') {
              done({ ok: false, message: `电视返回安装失败(阶段 ${stage}),请查看电视提示` });
            }
          }
        }
      });
      sock.on('error', (e) => done({ ok: false, message: `多屏互动连接失败: ${e.message}` }));
      sock.on('close', () => { if (!finished) done({ ok: false, message: '多屏互动连接被电视关闭' }); });
    });
  } finally {
    try {
      await runAdb(['-s', serial, 'reverse', '--remove', `tcp:${TCAST_SERVE_PORT}`], { timeoutMs: 10000 });
    } catch (_) {}
    try { server.close(); } catch (_) {}
  }
}

ipcMain.handle('adb:install', async (event, serial, apkPath) => {
  const log = makeLogger(event);
  const onStage = (text, percent) => {
    if (event.sender && !event.sender.isDestroyed()) {
      event.sender.send('adb:progress', { percent });
    }
    log(text + '\n', 'info');
  };
  log(`> adb -s ${serial} install -r "${apkPath}"\n`);
  const r = await runAdb(
    ['-s', serial, 'install', '-r', apkPath],
    { onLog: (t) => log(t), timeoutMs: 180000 }
  );
  const combined = (r.stdout + r.stderr).trim();
  const ok = r.code === 0 && !r.timedOut && /Success/i.test(combined) &&
    !/Failure|INSTALL_FAILED/i.test(combined) && !hasAdbError(combined);
  if (ok) return { ok: true, message: combined, code: r.code, method: 'adb' };

  // 雷鸟/TCL 新固件在 PackageManager 里拦截 ADB 安装,改设置开关无效。
  // 自动切换到「多屏互动」(系统 uid 的 PackageInstaller 会话)完成安装。
  if (/VERIFICATION_FAILURE|Install not allowed/i.test(combined)) {
    log('> 普通 ADB 安装被系统校验拦截,自动切换「多屏互动」通道...\n', 'info');
    try {
      const t = await tcastInstall(event, serial, apkPath, onStage);
      return {
        ok: t.ok, message: t.message, code: 0,
        method: t.ok ? 'multiscreen' : 'adb',
        hint: t.ok ? '' : `${t.message}。可点「修复安装校验」后重试。`,
        package: t.package,
      };
    } catch (e) {
      const msg = String((e && e.message) || e);
      log(`> 多屏互动通道不可用: ${msg}\n`, 'err');
      return {
        ok: false, message: combined, code: r.code,
        hint: `系统拦截了 ADB 安装,自动切换「多屏互动」也失败(${msg})。可点「修复安装校验」后重试;或用「文件传输」把 APK 推到电视,再在电视上的文件管理器里打开安装。`,
      };
    }
  }
  let hint = '';
  if (/VERIFICATION_FAILURE|verifier_verify_adb_installs|package_verifier/i.test(combined)) {
    hint = '检测到雷鸟/TCL 新系统的安装校验拦截。请点击「修复安装校验」后重新安装。';
    log(hint + '\n', 'err');
  }
  return { ok, message: combined, code: r.code, hint };
});

// 单文件推送核心:显式给出完整远程路径,推送后回读校验(可选触发媒体扫描)
async function pushOneFile(event, serial, localPath, remoteDir, opts = {}) {
  const { onPct, scan = true } = opts;
  const log = makeLogger(event);
  const dir = normalizeRemoteDir(remoteDir);
  const fileName = path.basename(localPath);
  const remotePath = `${dir}/${fileName}`;
  // 必须显式给出「完整远程文件路径」。若只推到目录(以 / 结尾),
  // adb 会自行从本地路径推导远程文件名,platform-tools 37.0.3 在 Windows
  // 下推导有缺陷:文件名会被截断/乱码(如 __tvpush_tmp.mkv → __tvpush_t,
  // 中文测试文件.apk → 中文),导致 remote couldn't create file 或文件找不到。
  log(`> adb -s ${serial} push "${localPath}" "${remotePath}"\n`);
  const r = await runAdb(
    ['-s', serial, 'push', localPath, remotePath],
    {
      timeoutMs: 300000,
      onLog: (t) => {
        log(t);
        const m = t.match(/(\d{1,3})%/);
        if (m) {
          const percent = Number(m[1]);
          if (onPct) onPct(percent);
          else if (event.sender && !event.sender.isDestroyed()) {
            event.sender.send('adb:progress', { percent });
          }
        }
      },
    }
  );
  const combined = (r.stdout + r.stderr).trim();
  // 提取实际推送的文件数量:0 或无法解析都不算成功
  const pm = combined.match(/(\d+)\s+files?\s*pushed/i) ||
             combined.match(/(\d+)\s+file\(s\)\s*pushed/i);
  const pushedCount = pm ? Number(pm[1]) : -1;
  const ok = r.code === 0 && !r.timedOut && pushedCount > 0 && !hasAdbError(combined);

  let verified = false;
  let remoteListing = '';
  let mediaPublished = false;
  if (ok) {
    log(`\n> 回读校验:adb -s ${serial} shell ls -la "${dir}"\n`, 'info');
    const v = await verifyPushedFile(serial, dir, fileName);
    verified = v.found;
    remoteListing = v.listing;
    if (v.found) {
      log(`[电视端已确认] ${v.line.trim()}\n`, 'ok');
      log(`文件完整路径:${remotePath}\n`, 'ok');
    } else {
      log(`[警告] 推送命令返回成功,但电视端 ${dir} 下没有找到 ${fileName}\n`, 'err');
      log(v.listing || '(目录为空或不可读)', 'adb');
    }
    if (scan) {
      try {
        const s = await triggerMediaScan(serial, remotePath);
        mediaPublished = s.published;
        if (s.output) log(s.output + '\n', 'adb');
        log(mediaPublished
          ? '> 已发布到媒体库(媒体中心/相册现在可以看到)\n'
          : '[警告] 媒体库发布未成功,文件在磁盘上但应用可能不显示\n', mediaPublished ? 'ok' : 'err');
      } catch (e) {
        log(`[警告] 媒体库发布异常:${String((e && e.message) || e)}\n`, 'err');
      }
    }
  }
  return {
    ok, verified, mediaPublished, message: combined, code: r.code,
    remoteDir: `${dir}/`, remotePath, remoteListing, timedOut: !!r.timedOut,
  };
}

ipcMain.handle('adb:push', async (event, serial, localPath, remoteDir) => {
  return await pushOneFile(event, serial, localPath, remoteDir);
});

// 批量传输:逐个推送,逐个回读校验,结束后统一刷新一次媒体库
ipcMain.handle('adb:push-many', async (event, serial, localPaths, remoteDir) => {
  const log = makeLogger(event);
  const dir = normalizeRemoteDir(remoteDir);
  const files = (Array.isArray(localPaths) ? localPaths : [])
    .filter((p) => typeof p === 'string' && p.trim());
  const results = [];
  let lastRemotePath = '';
  const emit = (payload) => {
    if (event.sender && !event.sender.isDestroyed()) {
      event.sender.send('adb:batch-progress', payload);
    }
  };
  for (let i = 0; i < files.length; i++) {
    const localPath = files[i];
    const name = path.basename(localPath);
    emit({ index: i, total: files.length, fileName: name, percent: 0, phase: 'start' });
    log(`\n=== 批量传输 ${i + 1}/${files.length}: ${name} ===\n`, 'info');
    let res;
    try {
      res = await pushOneFile(event, serial, localPath, dir, {
        scan: false,
        onPct: (percent) => emit({ index: i, total: files.length, fileName: name, percent, phase: 'pushing' }),
      });
    } catch (e) {
      res = { ok: false, verified: false, message: String((e && e.message) || e) };
    }
    results.push({ file: localPath, name, ...res });
    if (res.remotePath) lastRemotePath = res.remotePath;
    emit({ index: i, total: files.length, fileName: name, percent: 100, phase: 'done', ok: res.ok && res.verified });
  }
  // 批量逐个推送时关闭了单文件扫描,这里整卷发布一次,覆盖所有新文件
  // (含中文/空格文件名),避免只发布最后一个文件导致前面的看不到。
  let mediaPublished = false;
  if (results.some((x) => x.ok && x.verified)) {
    try {
      const s = await publishVolume(serial);
      mediaPublished = s.ok;
      if (s.output) log(s.output + '\n', 'adb');
      // 再对首个文件做一次精确发布,双保险
      if (lastRemotePath) {
        const one = await publishMediaFile(serial, lastRemotePath);
        mediaPublished = mediaPublished || one.ok;
      }
      log(mediaPublished
        ? '> 已发布到媒体库(媒体中心/相册现在可以看到)\n'
        : '[警告] 媒体库发布未成功,文件在磁盘上但应用可能不显示\n', mediaPublished ? 'ok' : 'err');
    } catch (e) {
      log(`[警告] 媒体库发布异常:${String((e && e.message) || e)}\n`, 'err');
    }
  }
  const successCount = results.filter((x) => x.ok && x.verified).length;
  const failCount = files.length - successCount;
  log(`\n=== 批量传输完成:成功 ${successCount} / 失败 ${failCount} ===\n`, failCount ? 'err' : 'ok');
  return {
    ok: files.length > 0 && failCount === 0,
    results, successCount, failCount, mediaPublished,
    total: files.length, remoteDir: `${dir}/`,
  };
});

// 列出电视目标目录,让用户直接看到文件在哪、是否存在
ipcMain.handle('adb:list-remote', async (_e, serial, remoteDir) => {
  const { code, listing, dir } = await listRemoteDir(serial, remoteDir);
  return {
    ok: code === 0 && !/no such file|not found|permission denied|opendir failed/i.test(listing),
    dir, listing,
  };
});

// 雷鸟/TCL 新系统会拦截 adb 安装的校验。这里把常见的几个开关都关一遍:
// 部分机型(如 mt5879)可通过 InstallConfig 配置永久放行;2026 款 T966D5
// 在 PackageManager 层直接拒绝,此时安装流程会自动改走「多屏互动」通道。
ipcMain.handle('adb:fix-install', async (event, serial) => {
  const log = makeLogger(event);
  let ok = true;
  let message = '';
  for (const c of [
    'settings put global verifier_verify_adb_installs 0',
    'settings put global package_verifier_enable 0',
    'content update --uri content://com.tcl.providers.config/InstallConfig --bind config_content:s:false',
    'am force-stop com.android.packageinstaller',
  ]) {
    log(`> adb -s ${serial} shell ${c}\n`);
    const r = await runAdb(['-s', serial, 'shell', c], { timeoutMs: 12000 });
    const out = (r.stdout + r.stderr).trim();
    if (out) { log(out + '\n'); message += out + '\n'; }
    if (r.code !== 0) ok = false;
  }
  const chk = await runAdb(
    ['-s', serial, 'shell', 'settings get global verifier_verify_adb_installs'],
    { timeoutMs: 8000 }
  );
  const value = (chk.stdout + chk.stderr).trim();
  log(`回读 verifier_verify_adb_installs = ${value || '(空)'}\n`, 'info');
  return { ok: ok && value === '0', message: message.trim(), value };
});

ipcMain.handle('adb:start-server', async () => {
  const r = await runAdb(['start-server'], { timeoutMs: 15000 });
  return { ok: r.code === 0, message: (r.stdout + r.stderr).trim() };
});

/* ---------- IPC: 系统对话框 -------------------------------------------- */
ipcMain.handle('dialog:select-apk', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择要安装的 APK 文件',
    filters: [
      { name: 'APK 安装包', extensions: ['apk'] },
      { name: '所有文件', extensions: ['*'] },
    ],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('dialog:select-file', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择要推送的文件',
    filters: [{ name: '所有文件', extensions: ['*'] }],
    properties: ['openFile'],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// 批量传输:一次选多个文件
ipcMain.handle('dialog:select-files', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择要推送的文件(可多选)',
    filters: [{ name: '所有文件', extensions: ['*'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (result.canceled || result.filePaths.length === 0) return [];
  return result.filePaths;
});

ipcMain.handle('shell:open-external', async (_e, url) => {
  if (/^https?:\/\//.test(url)) await shell.openExternal(url);
});

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  adbPath: getAdbPath(),
  adbExists: fs.existsSync(getAdbPath()),
  platform: process.platform,
  logPath: getLogFilePath(),
}));

// 打开日志文件所在文件夹,方便把日志发给别人排障
ipcMain.handle('app:open-log', () => {
  const p = getLogFilePath();
  try {
    if (!fs.existsSync(p)) fs.writeFileSync(p, '', 'utf8');
    writeLog('打开日志文件\n');
    shell.showItemInFolder(p);
  } catch (_) {}
  return p;
});
