import { useCallback, useEffect, useRef, useState } from 'react';

type Tab = 'install' | 'push';

const DEFAULT_PUSH_DIR = '/sdcard/Download/';

const PUSH_DIRS = [
  { path: '/sdcard/Download/', label: '下载', desc: 'Download' },
  { path: '/sdcard/DCIM/', label: '相机/图片', desc: 'DCIM' },
  { path: '/sdcard/Movies/', label: '影片', desc: 'Movies' },
  { path: '/sdcard/pictures/', label: '图片', desc: 'Pictures' },
  { path: '/sdcard/Music/', label: '音乐', desc: 'Music' },
];

function Icon({ name, size = 18 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    tv: <><rect x="2" y="6" width="20" height="13" rx="2" /><path d="M8 22h8M12 19v3" /></>,
    link: <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>,
    refresh: <><path d="M21 2v6h-6" /><path d="M3 12a9 9 0 0 1 15-6.7L21 8" /><path d="M3 22v-6h6" /><path d="M21 12a9 9 0 0 1-15 6.7L3 16" /></>,
    install: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5M12 15V3" /></>,
    push: <><path d="M12 16V4M7 9l5-5 5 5" /><path d="M20 16v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4" /></>,
    folder: <><path d="M3 7a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /></>,
    check: <path d="M20 6L9 17l-5-5" />,
    x: <><path d="M18 6L6 18M6 6l12 12" /></>,
    trash: <><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /></>,
    help: <><circle cx="12" cy="12" r="10" /><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01" /></>,
    dot: <circle cx="12" cy="12" r="5" fill="currentColor" stroke="none" />,
    info: <><circle cx="12" cy="12" r="10" /><path d="M12 16v-4M12 8h.01" /></>,
    scan: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3" /><path d="M12 12l6.4-6.4" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
  };
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}

export default function App() {
  const [ip, setIp] = useState('192.168.1.100');
  const [port, setPort] = useState(5555);
  const [devices, setDevices] = useState<Device[]>([]);
  const [selectedSerial, setSelectedSerial] = useState('');
  const [info, setInfo] = useState<DeviceInfo | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState<{ type: 'idle' | 'ok' | 'err' | 'info'; text: string }>({ type: 'idle', text: '未连接' });
  const [tab, setTab] = useState<Tab>('install');
  const [apkPath, setApkPath] = useState('');
  const [pushFiles, setPushFiles] = useState<string[]>([]);
  const [pushDir, setPushDir] = useState(DEFAULT_PUSH_DIR);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [logs, setLogs] = useState<{ id: number; text: string; kind: string }[]>([]);
  const [showHelp, setShowHelp] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState({ percent: 0, found: 0, phase: '' });
  const [scannedDevices, setScannedDevices] = useState<ScannedDevice[]>([]);
  const [pushResult, setPushResult] = useState<ActionResult | null>(null);
  const [batchResult, setBatchResult] = useState<BatchResult | null>(null);
  const [batchProgress, setBatchProgress] = useState<BatchProgress | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [dragOverDir, setDragOverDir] = useState('');
  const [remoteListing, setRemoteListing] = useState<RemoteListing | null>(null);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [fixBusy, setFixBusy] = useState(false);
  const [installHint, setInstallHint] = useState('');
  const [installNote, setInstallNote] = useState('');
  const logIdRef = useRef(0);
  const logEndRef = useRef<HTMLDivElement>(null);

  const appendLog = useCallback((text: string, kind = 'adb') => {
    if (!text) return;
    setLogs((prev) => [...prev.slice(-400), { id: ++logIdRef.current, text, kind }]);
  }, []);

  useEffect(() => {
    const offLog = window.tvAPI.onLog((p) => appendLog(p.text, p.kind));
    const offProgress = window.tvAPI.onProgress((p) => setProgress(p.percent));
    const offScan = window.tvAPI.onScanProgress((p) => setScanProgress(p));
    const offBatch = window.tvAPI.onBatchProgress((p) => setBatchProgress(p));
    window.tvAPI.startServer().catch(() => {});
    return () => { offLog(); offProgress(); offScan(); offBatch(); };
  }, [appendLog]);

  // 阻止 Electron 把拖入的文件当成页面导航
  useEffect(() => {
    const prevent = (e: DragEvent) => { e.preventDefault(); };
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, []);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  const refreshDevices = useCallback(async () => {
    try {
      const res = await window.tvAPI.devices();
      setDevices(res.devices);
      setSelectedSerial((cur) => {
        if (cur && res.devices.some((d) => d.serial === cur)) return cur;
        const online = res.devices.find((d) => d.state === 'device');
        return online ? online.serial : '';
      });
    } catch (e) {
      appendLog('读取设备列表失败: ' + e, 'err');
    }
  }, [appendLog]);

  useEffect(() => { refreshDevices(); }, [refreshDevices]);

  const selectedDevice = devices.find((d) => d.serial === selectedSerial);

  const handleSelectDevice = async (serial: string) => {
    setSelectedSerial(serial);
    setInfo(null);
    try {
      const data = await window.tvAPI.deviceInfo(serial);
      setInfo(data);
    } catch (e) {
      appendLog('获取设备信息失败: ' + e, 'err');
    }
  };

  const handleConnect = async () => {
    if (!ip.trim()) { setStatus({ type: 'err', text: '请输入电视 IP 地址' }); return; }
    setConnecting(true);
    setStatus({ type: 'info', text: `正在连接 ${ip}:${port} ...` });
    try {
      const res = await window.tvAPI.connect(ip.trim(), Number(port));
      if (res.ok && res.target) {
        setStatus({ type: 'ok', text: `已连接 ${res.target}` });
        appendLog(res.message, 'ok');
        await refreshDevices();
        setSelectedSerial(res.target);
        const data = await window.tvAPI.deviceInfo(res.target);
        setInfo(data);
      } else {
        setStatus({ type: 'err', text: '连接失败' });
        appendLog(res.message, 'err');
      }
    } catch (e) {
      setStatus({ type: 'err', text: '连接异常' });
      appendLog('连接异常: ' + e, 'err');
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    if (!selectedSerial) return;
    const res = await window.tvAPI.disconnect(selectedSerial);
    appendLog(res.message || '已断开', 'info');
    setStatus({ type: 'idle', text: '未连接' });
    setInfo(null);
    await refreshDevices();
  };

  const handleScan = async () => {
    setScanning(true);
    setScanProgress({ percent: 0, found: 0, phase: '准备扫描' });
    setScannedDevices([]);
    appendLog(`> 开始扫描局域网 ${port || 5555} 端口...\n`, 'info');
    try {
      const res = await window.tvAPI.scan(Number(port) || 5555);
      setScannedDevices(res.devices);
      if (res.ok) {
        const online = res.devices.filter((d) => d.connected);
        setStatus({
          type: online.length ? 'ok' : 'err',
          text: online.length
            ? `扫描完成,发现 ${online.length} 台设备`
            : '扫描完成,未发现可连接的设备',
        });
        appendLog(
          `扫描完成:网段 ${res.prefixes.join(', ')} · 开放端口 ${res.devices.length} · 可连接 ${online.length}\n`,
          'ok'
        );
        await refreshDevices();
      } else {
        setStatus({ type: 'err', text: '扫描失败: ' + (res.error || '未知错误') });
        appendLog('扫描失败: ' + res.error, 'err');
      }
    } catch (e) {
      setStatus({ type: 'err', text: '扫描异常' });
      appendLog('扫描异常: ' + e, 'err');
    } finally {
      setScanning(false);
    }
  };

  const handleSelectScanned = async (d: ScannedDevice) => {
    setStatus({ type: 'info', text: `正在连接 ${d.name} ...` });
    try {
      const res = await window.tvAPI.connect(d.ip, d.port);
      if (res.ok && res.target) {
        setStatus({ type: 'ok', text: `已连接 ${d.name} (${res.target})` });
        appendLog(res.message, 'ok');
        setIp(d.ip);
        setPort(d.port);
        await refreshDevices();
        setSelectedSerial(res.target);
        const data = await window.tvAPI.deviceInfo(res.target);
        setInfo(data);
        setScannedDevices((prev) => prev.map((x) =>
          x.target === d.target ? { ...x, connected: true } : x
        ));
      } else {
        setStatus({ type: 'err', text: `无法连接 ${d.name}` });
        appendLog(res.message, 'err');
      }
    } catch (e) {
      setStatus({ type: 'err', text: '连接异常' });
      appendLog('连接异常: ' + e, 'err');
    }
  };

  const requireDevice = (): boolean => {
    if (!selectedDevice || selectedDevice.state !== 'device') {
      setStatus({ type: 'err', text: '请先连接一台在线电视' });
      return false;
    }
    return true;
  };

  const handleChooseApk = async () => {
    const p = await window.tvAPI.selectApk();
    if (p) setApkPath(p);
  };

  const handleInstall = async () => {
    if (!requireDevice()) return;
    if (!apkPath) { setStatus({ type: 'err', text: '请先选择 APK 文件' }); return; }
    setBusy(true);
    setProgress(0);
    setInstallHint('');
    setInstallNote('');
    setStatus({ type: 'info', text: '正在安装,请稍候...' });
    try {
      const res = await window.tvAPI.install(selectedSerial, apkPath);
      appendLog(res.message, res.ok ? 'ok' : 'err');
      setInstallHint(res.hint || '');
      if (res.ok) {
        if (res.method === 'multiscreen') {
          setInstallNote('这台电视的系统会拦截普通 ADB 安装,已自动改走「多屏互动」通道完成安装(电视右上角会出现接收提示,软件已自动确认)。');
          setStatus({ type: 'ok', text: '安装成功 · 已通过多屏互动通道' });
        } else {
          setStatus({ type: 'ok', text: '安装成功' });
        }
      } else {
        setStatus({ type: 'err', text: '安装失败' });
      }
    } catch (e) {
      setStatus({ type: 'err', text: '安装异常' });
      appendLog('安装异常: ' + e, 'err');
    } finally {
      setBusy(false);
      setProgress(0);
    }
  };

  /* ---------- 文件传输:多文件 / 拖拽 ---------------------------------- */
  const addFiles = useCallback((paths: string[]) => {
    if (!paths.length) return;
    setPushFiles((prev) => {
      const next = [...prev];
      for (const p of paths) if (p && !next.includes(p)) next.push(p);
      return next;
    });
  }, []);

  const pathsFromDrop = (e: React.DragEvent): string[] => {
    const files = Array.from(e.dataTransfer?.files || []);
    return files.map((f) => window.tvAPI.getPathForFile(f)).filter(Boolean);
  };

  const handleChooseFiles = async () => {
    const ps = await window.tvAPI.selectFiles();
    if (ps && ps.length) addFiles(ps);
  };

  const startPush = async (paths: string[], dir: string) => {
    if (!requireDevice()) return;
    if (!paths.length) { setStatus({ type: 'err', text: '请先选择或拖入要推送的文件' }); return; }
    setBusy(true);
    setProgress(0);
    setPushResult(null);
    setBatchResult(null);
    setBatchProgress(null);
    setStatus({ type: 'info', text: `正在传输 ${paths.length} 个文件到 ${dir} ...` });
    try {
      const res = await window.tvAPI.pushMany(selectedSerial, paths, dir.trim() || DEFAULT_PUSH_DIR);
      setBatchResult(res);
      if (res.results.length === 1) setPushResult(res.results[0]);
      setProgress(100);
      setStatus(res.ok
        ? { type: 'ok', text: `传输成功 ${res.successCount}/${res.total} · 电视端已确认` }
        : { type: 'err', text: `传输完成:成功 ${res.successCount},失败 ${res.failCount}` });
    } catch (e) {
      setStatus({ type: 'err', text: '推送异常' });
      appendLog('推送异常: ' + e, 'err');
    } finally {
      setBusy(false);
      setBatchProgress(null);
    }
  };

  const handlePush = () => startPush(pushFiles, pushDir);

  // 把文件直接拖到某个目录卡片上 → 立即传输到该目录
  const handleDropOnDir = (e: React.DragEvent, dirPath: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverDir('');
    const paths = pathsFromDrop(e);
    if (!paths.length) return;
    setPushDir(dirPath);
    addFiles(paths);
    void startPush(paths, dirPath);
  };

  const handleListRemote = async () => {
    if (!requireDevice()) return;
    setRemoteBusy(true);
    try {
      const res = await window.tvAPI.listRemote(selectedSerial, pushDir.trim() || DEFAULT_PUSH_DIR);
      setRemoteListing(res);
      appendLog(`> 电视目录 ${res.dir}:\n${res.listing}\n`, res.ok ? 'info' : 'err');
    } catch (e) {
      appendLog('读取电视目录失败: ' + e, 'err');
    } finally {
      setRemoteBusy(false);
    }
  };

  const handleFixInstall = async () => {
    if (!requireDevice()) return;
    setFixBusy(true);
    try {
      const res = await window.tvAPI.fixInstall(selectedSerial);
      if (res.message) appendLog(res.message, 'adb');
      setStatus(res.ok
        ? { type: 'ok', text: '安装校验已关闭,可重新尝试安装 APK' }
        : { type: 'err', text: '修复未成功,请查看日志' });
      if (res.ok) setInstallHint('');
    } catch (e) {
      setStatus({ type: 'err', text: '修复异常' });
      appendLog('修复异常: ' + e, 'err');
    } finally {
      setFixBusy(false);
    }
  };

  const clearLogs = () => setLogs([]);

  const handleOpenLog = async () => {
    try {
      const p = await window.tvAPI.openLog();
      appendLog('日志文件:' + p + '\n', 'info');
    } catch (e) {
      appendLog('打开日志失败: ' + e, 'err');
    }
  };

  const fileName = (p: string) => p.split(/[\\/]/).pop() || p;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-icon"><Icon name="tv" size={22} /></span>
          <div>
            <div className="brand-name">TV Push <span>电视助手</span></div>
            <div className="brand-sub">电脑端 → 安卓电视 · 无线推送工具</div>
          </div>
        </div>
        <div className="topbar-actions">
          <button className="icon-btn" title="使用帮助" onClick={() => setShowHelp(true)}>
            <Icon name="help" size={19} />
          </button>
        </div>
      </header>

      <div className="body">
        <aside className="sidebar">
          <section className="panel">
            <div className="panel-title"><Icon name="link" size={16} /> 连接电视</div>
            <label className="field-label">电视 IP 地址</label>
            <input className="input" value={ip} onChange={(e) => setIp(e.target.value)}
              placeholder="例如 192.168.1.100" spellCheck={false} />
            <label className="field-label">ADB 端口</label>
            <input className="input" type="number" value={port}
              onChange={(e) => setPort(Number(e.target.value))} placeholder="5555" />
            <div className="btn-row">
              <button className="btn btn-primary" onClick={handleConnect} disabled={connecting}>
                <Icon name="link" size={16} /> {connecting ? '连接中...' : '连接'}
              </button>
              <button className="btn btn-ghost" onClick={handleDisconnect}
                disabled={!selectedSerial} title="断开当前设备">
                <Icon name="x" size={16} /> 断开
              </button>
            </div>
            <button className="btn btn-scan" onClick={handleScan} disabled={scanning}>
              <Icon name="scan" size={16} /> {scanning ? `扫描中 ${scanProgress.percent}%` : '扫描局域网设备'}
            </button>
            {scanning && (
              <div className="scan-progress">
                <div className="scan-progress-bar">
                  <div className="scan-progress-fill" style={{ width: `${scanProgress.percent}%` }} />
                </div>
                <div className="scan-progress-meta">
                  <span>{scanProgress.phase || '正在扫描'}</span>
                  <span>发现 {scanProgress.found} 台</span>
                </div>
              </div>
            )}
            <div className={`status status-${status.type}`}>
              <span className="status-dot" /> {status.text}
            </div>
          </section>

          <section className="panel">
            <div className="panel-title">
              <Icon name="scan" size={16} /> 局域网设备
              <button className="mini-btn" onClick={handleScan} disabled={scanning}
                title="重新扫描" style={{ marginLeft: 'auto' }}>
                <Icon name="refresh" size={15} />
              </button>
            </div>
            {scannedDevices.length === 0 ? (
              <div className="empty">尚未扫描<br /><small>点击上方「扫描局域网设备」查找电视</small></div>
            ) : (
              <div className="device-list">
                {scannedDevices.map((d) => (
                  <button key={d.target}
                    className={`device-item ${d.target === selectedSerial ? 'active' : ''}`}
                    onClick={() => handleSelectScanned(d)}
                    title={d.connected ? '点击连接并选中此设备' : '该设备端口开放但连接验证失败'}>
                    <span className={`device-state ${d.connected ? 'online' : 'offline'}`}>
                      <Icon name="dot" size={10} />
                    </span>
                    <span className="device-meta">
                      <span className="device-serial">{d.name}</span>
                      <span className="device-model">
                        {d.target}{d.androidVersion ? ` · Android ${d.androidVersion}` : ''}
                        {d.connected ? '' : ' · 验证失败'}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-title">
              <Icon name="tv" size={16} /> 设备列表
              <button className="mini-btn" onClick={refreshDevices} title="刷新设备">
                <Icon name="refresh" size={15} />
              </button>
            </div>
            {devices.length === 0 ? (
              <div className="empty">暂无设备<br /><small>连接后会自动出现在这里</small></div>
            ) : (
              <div className="device-list">
                {devices.map((d) => (
                  <button key={d.serial}
                    className={`device-item ${d.serial === selectedSerial ? 'active' : ''}`}
                    onClick={() => handleSelectDevice(d.serial)}>
                    <span className={`device-state ${d.state === 'device' ? 'online' : 'offline'}`}>
                      <Icon name="dot" size={10} />
                    </span>
                    <span className="device-meta">
                      <span className="device-serial">{d.serial}</span>
                      <span className="device-model">{d.model || d.state}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </aside>

        <main className="main">
          {selectedDevice && (
            <section className="device-card">
              <div className="device-card-head">
                <span className="device-card-title"><Icon name="info" size={16} /> 当前设备</span>
                <span className={`badge ${selectedDevice.state === 'device' ? 'badge-ok' : 'badge-warn'}`}>
                  {selectedDevice.state === 'device' ? '在线' : selectedDevice.state}
                </span>
              </div>
              <div className="info-grid">
                <InfoCell label="序列号" value={info?.serial || selectedDevice.serial} />
                <InfoCell label="型号" value={info?.['ro.product.model'] || selectedDevice.model || '—'} />
                <InfoCell label="品牌" value={info?.['ro.product.brand'] || '—'} />
                <InfoCell label="Android 版本" value={info ? `${info['ro.build.version.release']} (API ${info['ro.build.version.sdk']})` : '—'} />
                <InfoCell label="分辨率" value={info?.resolution?.replace('Physical size:', '').trim() || '—'} />
                <InfoCell label="像素密度" value={info?.density?.replace('Physical density:', '').trim() || '—'} />
              </div>
            </section>
          )}

          <section className="panel work-panel">
            <div className="tabs">
              <button className={`tab ${tab === 'install' ? 'active' : ''}`} onClick={() => setTab('install')}>
                <Icon name="install" size={16} /> 安装 APK
              </button>
              <button className={`tab ${tab === 'push' ? 'active' : ''}`} onClick={() => setTab('push')}>
                <Icon name="push" size={16} /> 文件传输
              </button>
            </div>

            {tab === 'install' ? (
              <div className="tab-content">
                <p className="hint">选择电脑上的 APK 安装包,推送并安装到已连接的安卓电视。</p>
                <div className="file-picker" onClick={handleChooseApk}>
                  <span className="file-icon"><Icon name="install" size={22} /></span>
                  <div className="file-text">
                    <div className="file-label">APK 文件</div>
                    <div className={`file-value ${apkPath ? '' : 'placeholder'}`}>
                      {apkPath ? fileName(apkPath) : '点击选择 .apk 文件'}
                    </div>
                    {apkPath && <div className="file-full">{apkPath}</div>}
                  </div>
                  <span className="file-action">浏览</span>
                </div>
                <Progress busy={busy} progress={progress} />
                <div className="action-row">
                  <button className="btn btn-primary btn-lg" onClick={handleInstall}
                    disabled={busy || !apkPath || !selectedDevice}>
                    <Icon name="install" size={18} /> {busy ? '处理中...' : '安装到电视'}
                  </button>
                  <span className="tip">雷鸟/TCL 拦截 ADB 安装时会自动切换「多屏互动」通道</span>
                </div>
                <div className="remote-tools">
                  <button className="btn btn-ghost" onClick={handleFixInstall}
                    disabled={fixBusy || !selectedDevice}>
                    <Icon name="help" size={16} /> {fixBusy ? '处理中...' : '修复安装校验(雷鸟/TCL)'}
                  </button>
                  <span className="tip">出现 INSTALL_FAILED_VERIFICATION_FAILURE 时点这里</span>
                </div>
                {installNote && (
                  <div className="result-card result-ok">
                    <div className="result-head"><Icon name="check" size={16} /><strong>安装通道说明</strong></div>
                    <div className="result-tips">{installNote}</div>
                  </div>
                )}
                {installHint && (
                  <div className="result-card result-err">
                    <div className="result-tips">{installHint}</div>
                  </div>
                )}
              </div>
            ) : (
              <div className="tab-content">
                <p className="hint">把电脑上的任意文件推送到电视存储。支持一次选多个文件、拖拽批量传输。</p>

                <label className="field-label">选择电视上的目标目录</label>
                <div className="dir-grid">
                  {PUSH_DIRS.map((d) => (
                    <button key={d.path}
                      className={`dir-card ${pushDir === d.path ? 'active' : ''} ${dragOverDir === d.path ? 'drag' : ''}`}
                      onClick={() => setPushDir(d.path)}
                      onDragOver={(e) => { e.preventDefault(); setDragOverDir(d.path); }}
                      onDragLeave={() => setDragOverDir('')}
                      onDrop={(e) => handleDropOnDir(e, d.path)}
                      title={`拖文件到此处可直接传输到 ${d.path}`}>
                      <Icon name="folder" size={18} />
                      <span className="dir-name">{d.label}</span>
                      <span className="dir-path">{d.path}</span>
                    </button>
                  ))}
                </div>
                <label className="field-label">自定义目录(可手动输入)</label>
                <input className="input" value={pushDir} onChange={(e) => setPushDir(e.target.value)}
                  placeholder={DEFAULT_PUSH_DIR} spellCheck={false} />

                <div className={`drop-zone ${dragOver ? 'over' : ''}`}
                  onClick={handleChooseFiles}
                  onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    addFiles(pathsFromDrop(e));
                  }}>
                  <span className="drop-icon"><Icon name="plus" size={24} /></span>
                  <div className="drop-title">拖拽文件到这里,或点击选择文件(可多选)</div>
                  <div className="drop-sub">也可直接把文件拖到上方某个目录卡片,立即传输到该目录</div>
                </div>

                {pushFiles.length > 0 && (
                  <div className="file-queue">
                    <div className="queue-head">
                      <span>待传输 <strong>{pushFiles.length}</strong> 个文件 → {pushDir}</span>
                      <button className="mini-btn" onClick={() => setPushFiles([])} title="清空列表">
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                    <div className="queue-list">
                      {pushFiles.map((p) => (
                        <div key={p} className="queue-item">
                          <Icon name="folder" size={14} />
                          <span className="queue-name" title={p}>{fileName(p)}</span>
                          <button className="queue-remove" title="移除"
                            onClick={() => setPushFiles((prev) => prev.filter((x) => x !== p))}>
                            <Icon name="x" size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {busy && batchProgress && (
                  <div className="batch-progress">
                    <div className="batch-progress-head">
                      第 {batchProgress.index + 1}/{batchProgress.total} 个 · {batchProgress.fileName}
                    </div>
                    <div className="progress-bar">
                      <div className="progress-fill" style={{ width: `${batchProgress.percent}%` }} />
                    </div>
                    <span className="progress-text">{batchProgress.percent}%</span>
                  </div>
                )}

                <div className="action-row">
                  <button className="btn btn-primary btn-lg" onClick={handlePush}
                    disabled={busy || !pushFiles.length || !selectedDevice}>
                    <Icon name="push" size={18} /> {busy ? '传输中...' : `批量推送到电视${pushFiles.length ? ` (${pushFiles.length})` : ''}`}
                  </button>
                  <span className="tip">推送后会逐个回读电视目录校验</span>
                </div>
                <div className="remote-tools">
                  <button className="btn btn-ghost" onClick={handleListRemote}
                    disabled={remoteBusy || !selectedDevice}>
                    <Icon name="folder" size={16} /> {remoteBusy ? '读取中...' : '查看电视目录'}
                  </button>
                  <span className="tip">直接核对文件是否真的到了电视</span>
                </div>

                {batchResult && batchResult.total > 1 && (
                  <div className={`result-card ${batchResult.ok ? 'result-ok' : 'result-err'}`}>
                    <div className="result-head">
                      <Icon name={batchResult.ok ? 'check' : 'info'} size={16} />
                      <strong>批量传输完成 · 成功 {batchResult.successCount} / 失败 {batchResult.failCount} → {batchResult.remoteDir}</strong>
                    </div>
                    <div className="batch-results">
                      {batchResult.results.map((r) => (
                        <div key={r.file} className={`batch-item ${r.ok && r.verified ? 'ok' : 'err'}`}>
                          <Icon name={r.ok && r.verified ? 'check' : 'x'} size={13} />
                          <span className="batch-item-name" title={r.file}>{r.name}</span>
                          <span className="batch-item-state">{r.ok && r.verified ? '电视端已确认' : '失败'}</span>
                        </div>
                      ))}
                    </div>
                    <div className={`result-path ${batchResult.mediaPublished ? '' : 'result-path-warn'}`}>
                      {batchResult.mediaPublished
                        ? '媒体库:已发布,媒体中心/相册现在可以看到'
                        : '媒体库:发布未成功,文件在磁盘上但应用可能不显示(可重启电视或重新推送一次)'}
                    </div>
                    <div className="result-tips">
                      ADB 推送是静默的,电视屏幕不会弹提示。已自动把文件发布到媒体库;若仍不显示,退出并重进媒体中心/相册,或重启电视。
                    </div>
                  </div>
                )}

                {pushResult && (!batchResult || batchResult.total <= 1) && (
                  <div className={`result-card ${
                    pushResult.ok && pushResult.verified ? 'result-ok'
                      : pushResult.ok ? 'result-warn' : 'result-err'
                  }`}>
                    <div className="result-head">
                      <Icon name={pushResult.ok && pushResult.verified ? 'check' : 'info'} size={16} />
                      <strong>
                        {pushResult.ok && pushResult.verified
                          ? '推送成功 · 电视端已确认文件存在'
                          : pushResult.ok
                            ? '推送命令成功 · 但电视端没找到该文件'
                            : '推送失败'}
                      </strong>
                    </div>
                    {pushResult.remotePath && (
                      <div className="result-path">电视路径:{pushResult.remotePath}</div>
                    )}
                    {pushResult.ok && pushResult.verified && (
                      <div className={`result-path ${pushResult.mediaPublished ? '' : 'result-path-warn'}`}>
                        {pushResult.mediaPublished
                          ? '媒体库:已发布,媒体中心/相册现在可以看到'
                          : '媒体库:发布未成功,文件在磁盘上但应用可能不显示'}
                      </div>
                    )}
                    <div className="result-tips">
                      {pushResult.ok && pushResult.verified
                        ? 'ADB 推送是静默的,电视屏幕本来就不会弹提示。文件已自动发布到媒体库;若仍不显示,退出并重进媒体中心/相册,或重启电视。'
                        : pushResult.ok
                          ? '文件可能落到了别的目录或目标目录不可读。点「查看电视目录」核对,或把目标目录改回 /sdcard/Download/ 再推一次。'
                          : pushResult.timedOut
                            ? '推送超时,文件可能不完整。请检查网络后重试。'
                            : '请看下方运行日志里的 adb 输出定位原因。'}
                    </div>
                  </div>
                )}

                {remoteListing && (
                  <div className="remote-list">
                    <div className="remote-list-head">{remoteListing.dir}</div>
                    <pre>{remoteListing.ok
                      ? remoteListing.listing
                      : `(目录不存在或无法读取)\n${remoteListing.listing}`}</pre>
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="panel log-panel">
            <div className="panel-title">
              <Icon name="info" size={16} /> 运行日志
              <div className="log-actions">
                <button className="mini-btn" onClick={handleOpenLog} title="打开日志文件(排查问题时可把该文件发给别人)">
                  <Icon name="folder" size={15} />
                </button>
                <button className="mini-btn" onClick={clearLogs} title="清空界面日志(日志文件保留)">
                  <Icon name="trash" size={15} />
                </button>
              </div>
            </div>
            <div className="log-box">
              {logs.length === 0 ? (
                <div className="log-empty">操作日志会显示在这里</div>
              ) : (
                logs.map((l) => <div key={l.id} className={`log-line log-${l.kind}`}>{l.text}</div>)
              )}
              <div ref={logEndRef} />
            </div>
          </section>
        </main>
      </div>

      {showHelp && <HelpModal onClose={() => setShowHelp(false)} />}
    </div>
  );
}

function InfoCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="info-cell">
      <div className="info-label">{label}</div>
      <div className="info-value" title={value}>{value}</div>
    </div>
  );
}

function Progress({ busy, progress }: { busy: boolean; progress: number }) {
  if (!busy && progress === 0) return null;
  const pct = progress > 0 ? progress : 0;
  return (
    <div className="progress-wrap">
      <div className="progress-bar">
        <div className={`progress-fill ${progress === 0 ? 'indeterminate' : ''}`}
          style={progress > 0 ? { width: `${pct}%` } : undefined} />
      </div>
      <span className="progress-text">{progress > 0 ? `${pct}%` : '处理中'}</span>
    </div>
  );
}

function HelpModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>使用说明</h2>
          <button className="icon-btn" onClick={onClose}><Icon name="x" size={18} /></button>
        </div>
        <div className="modal-body">
          <ol className="steps">
            <li>
              <strong>电视开启开发者选项</strong>
              <p>设置 → 关于本机 → 连续点击"版本号"7 次,直到提示已进入开发者模式。</p>
            </li>
            <li>
              <strong>开启 ADB / USB 调试</strong>
              <p>在"开发者选项"中打开"USB 调试"或"网络 ADB 调试"(不同品牌名称略有差异)。</p>
            </li>
            <li>
              <strong>让电视与电脑处于同一局域网</strong>
              <p>连接同一个路由器,并在电视的网络设置里查看它的 IP 地址。</p>
            </li>
            <li>
              <strong>首次使用需先用数据线激活网络调试</strong>
              <p>部分电视需先用 USB 数据线连接电脑执行一次 <code>adb tcpip 5555</code>,之后才能无线连接。本工具内置 ADB,也可在命令行中进入 <code>bin/platform-tools</code> 目录执行。</p>
            </li>
            <li>
              <strong>扫描并选中电视设备</strong>
              <p>点击左侧「扫描局域网设备」,工具会探测本机网段的 ADB 端口并列出设备名称与 IP。点击目标设备即自动连接并选中,随后就能安装 APK 或推送文件。若扫描不到,也可手动输入电视 IP 后点击「连接」。</p>
            </li>
            <li>
              <strong>安装 APK:雷鸟/TCL 自动走「多屏互动」</strong>
              <p>雷鸟/TCL 新固件(含鹏7 Plus 2026 款)会拦截普通 ADB 安装,报 <code>INSTALL_FAILED_VERIFICATION_FAILURE</code>,改设置开关也无效。本工具检测到后会自动切换到电视自带的「多屏互动」通道(端口 6553):在本机临时起一个下载服务、通过 ADB 端口转发让电视下载 APK、并自动帮你确认电视右上角的接收提示,全程无需操作遥控器。也可点「修复安装校验」尝试关闭校验开关。</p>
            </li>
            <li>
              <strong>文件传输:目录、批量、拖拽</strong>
              <p>在「文件传输」页直接选择 Download / DCIM / Movies / Pictures / Music 目录,或手动输入其它路径。点击虚线框可一次选多个文件,也可把文件从资源管理器直接拖进来加入待传列表后批量推送。若把文件拖到某个目录卡片上,会立即按该目录开始传输,不必再点按钮。每个文件推送后都会回读电视目录做校验。</p>
            </li>
            <li>
              <strong>推送后在电视上找不到文件?</strong>
              <p>ADB 推送是静默的,电视屏幕不会有任何提示。软件推送后会自动回读电视目录做校验,结果卡片会明确告诉你文件是否真的到了电视。若显示"电视端已确认",请到电视「本地存储」对应目录查看,别在 CX 文件管理器的网络共享位置里找;还看不到就下拉刷新或重启文件管理器。也可用「查看电视目录」直接列出文件。</p>
            </li>
          </ol>
          <div className="note">
            <Icon name="info" size={16} />
            <span>排查问题时可点运行日志右上角的文件夹图标打开日志文件,把它发给别人即可定位原因。</span>
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn btn-primary" onClick={onClose}>知道了</button>
        </div>
      </div>
    </div>
  );
}
